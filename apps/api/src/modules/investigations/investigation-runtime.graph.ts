import { randomUUID } from "node:crypto";

import {
  completeMessageTurn,
  createReplyRuntimeContext,
  createInitialRuntimeState,
  INVESTIGATION_COMPANION_ID,
  prepareSynchronizedMessageTurn,
  PreparedMessageTurn,
  resolveInvestigationRuntimeScene,
  submitAccusationForCase,
} from "@detectives/case-engine";
import {
  AccusationResult,
  CaseDefinition,
  CharacterDialoguePolicy,
  CharacterReplyTrace,
  CreateRuntimeForkResult,
  InvestigationAccusationReviewOption,
  InvestigationRuntimeAudit,
  InvestigationRuntimeAuditCaseSceneMetric,
  InvestigationRuntimeAuditCaseSessionTelemetry,
  InvestigationRuntimeAuditCaseTelemetry,
  InvestigationRuntimeAuditCollectionChange,
  InvestigationRuntimeAuditComparison,
  InvestigationRuntimeAuditCheckpoint,
  InvestigationRuntimeAuditFieldChange,
  InvestigationRuntimeAuditNamespace,
  InvestigationRuntimeAccusationReviewInterrupt,
  InvestigationRuntimeAuditReplay,
  InvestigationRuntimeAuditSnapshot,
  InvestigationRuntimeAuditTask,
  InvestigationRuntimeAuditWorkerRun,
  InvestigationRuntimeAuditWorkerSceneMetric,
  InvestigationRuntimeAuditWorkerTelemetry,
  InvestigationRuntimeWorkerStrategyConfidence,
  InvestigationRuntimeForkInfo,
  InvestigationRuntimePendingInterrupt,
  InvestigationRuntimePlayerChoiceInterrupt,
  InvestigationRuntimeState,
  InvestigationSessionSummary,
  InvestigationSession,
  InvestigationSuggestedAction,
  PruneRuntimeForksResult,
  RequestAccusationReviewInterruptResult,
  RequestPlayerChoiceInterruptResult,
  ResumeAccusationReviewInterruptResult,
  ResumePlayerChoiceInterruptResult,
  SendMessageCommand,
  SendMessageResult,
} from "@detectives/contracts";
import {
  Annotation,
  BaseCheckpointSaver,
  CheckpointMetadata,
  CheckpointTuple,
  Command,
  END,
  START,
  StateSnapshot,
  StateGraph,
  interrupt,
} from "@langchain/langgraph";
import { Injectable } from "@nestjs/common";

import { DatabaseService } from "../database/database.service";
import { CharacterReplyClient } from "./character-reply.client";
import {
  createInvestigationRuntimeSaver,
  type InvestigationRuntimeSaver,
} from "./investigation-runtime.checkpointer";

type GraphAction =
  | "synchronize"
  | "message"
  | "accusation"
  | "interrupt_player_choice"
  | "interrupt_accusation_review";

type AccusationInput = {
  suspectId: string;
  rationale: string;
};

type PlayerChoiceResume = {
  choiceId: string;
};

type AccusationReviewResume = {
  suspectId: string;
  rationale: string;
};

type WorkerRoute = "selected" | "skipped";
type SceneFlowKind = InvestigationRuntimeState["phase"];
type SemanticSceneFlowKind = Extract<
  SceneFlowKind,
  "briefing" | "fieldwork" | "interrogation" | "analysis" | "accusation"
>;
type AccusationOutcomeSceneKind = Extract<
  SceneFlowKind,
  "analysis" | "accusation" | "resolution"
>;
type SemanticAccusationOutcomeSceneKind = Extract<
  AccusationOutcomeSceneKind,
  "analysis" | "resolution"
>;
type RuntimeSceneSemantics = {
  kind: SceneFlowKind;
  mode: string;
  focusCharacterIds: string[];
  focusEvidenceIds: string[];
  promptNotes: string[];
};
type RuntimeScenePromptPolicy = CharacterDialoguePolicy & {
  threadLimit: number;
  noteLimit: number;
};

type RuntimeAuditOptions = {
  source?: InvestigationRuntimeAuditCheckpoint["source"];
  step?: number;
  checkpointId?: string;
  checkpointNs?: string;
  beforeCheckpointId?: string;
  compareToCheckpointNs?: string;
  compareToCheckpointId?: string;
  limit?: number;
};

type CreateRuntimeForkOptions = {
  checkpointId?: string;
  sourceCheckpointNs?: string;
};

type PruneRuntimeForksOptions = {
  keepCheckpointNs?: string[];
};

type RuntimeAuditWorkerRunAccumulator = InvestigationRuntimeAuditWorkerRun;
type RuntimeAuditWorkerSceneMetricAccumulator = {
  sceneKind: SceneFlowKind;
  runCount: number;
  completedRunCount: number;
  workerSelectedCount: number;
  workerSkippedCount: number;
  workerCallCount: number;
  multiWorkerRunCount: number;
  maxWorkerCallCount: number;
};
type RuntimeAuditCaseSceneMetricAccumulator =
  RuntimeAuditWorkerSceneMetricAccumulator & {
    sessionCount: number;
  };
type CaseRuntimeTelemetryEntry = {
  summary: InvestigationSessionSummary;
  telemetry: InvestigationRuntimeAuditWorkerTelemetry;
  isCurrent: boolean;
};

const MIN_WORKER_STRATEGY_RUNS = 3;
const HIGH_CONFIDENCE_WORKER_STRATEGY_RUNS = 5;

const RuntimeState = Annotation.Root({
  caseDefinition: Annotation<CaseDefinition>,
  session: Annotation<InvestigationSession>,
  action: Annotation<GraphAction>,
  messageCommand: Annotation<SendMessageCommand | null>,
  accusationInput: Annotation<AccusationInput | null>,
  preparedTurn: Annotation<PreparedMessageTurn | null>,
  replyContent: Annotation<string>,
  replyTrace: Annotation<CharacterReplyTrace | null>,
  sendMessageResult: Annotation<SendMessageResult | null>,
  accusationResult: Annotation<AccusationResult | null>,
  messageFlowStage: Annotation<string | null>,
  accusationFlowStage: Annotation<string | null>,
  sceneFlowKind: Annotation<SceneFlowKind | null>,
  sceneSemantics: Annotation<RuntimeSceneSemantics | null>,
  sceneFlowStage: Annotation<string | null>,
  workerRoute: Annotation<WorkerRoute | null>,
  workerStepCount: Annotation<number | null>,
  playerChoiceResume: Annotation<PlayerChoiceResume | null>,
  playerChoiceResult: Annotation<InvestigationSuggestedAction | null>,
  playerChoiceRoute: Annotation<InvestigationSuggestedAction["kind"] | null>,
  playerChoiceStage: Annotation<string | null>,
  accusationReviewResume: Annotation<AccusationReviewResume | null>,
  accusationReviewResult:
    Annotation<InvestigationAccusationReviewOption | null>,
  accusationReviewStage: Annotation<string | null>,
});

const FORK_SOURCE_CHECKPOINT_NS_KEY = "forkSourceCheckpointNs";
const FORK_SOURCE_CHECKPOINT_ID_KEY = "forkSourceCheckpointId";

function clampMetric(value: number, min = -3, max = 5): number {
  return Math.max(min, Math.min(max, value));
}

function getUnlockedCharacters(
  caseDefinition: CaseDefinition,
  session: InvestigationSession,
) {
  const characterMap = new Map(
    caseDefinition.characters.map((character) => [character.id, character]),
  );

  return session.unlockedCharacterIds
    .map((characterId) => characterMap.get(characterId))
    .filter((character): character is CaseDefinition["characters"][number] =>
      Boolean(character),
    );
}

function getUnlockedEvidence(
  caseDefinition: CaseDefinition,
  session: InvestigationSession,
) {
  const evidenceMap = new Map(
    caseDefinition.evidence.map((evidence) => [evidence.id, evidence]),
  );

  return session.unlockedEvidenceIds
    .map((evidenceId) => evidenceMap.get(evidenceId))
    .filter((evidence): evidence is CaseDefinition["evidence"][number] =>
      Boolean(evidence),
    );
}

function summarizeJournal(previous: string[], additions: string[]): string[] {
  const merged = [...previous];

  for (const entry of additions) {
    const normalized = entry.trim();

    if (!normalized) {
      continue;
    }

    if (merged.at(-1) === normalized) {
      continue;
    }

    merged.push(normalized);
  }

  return merged.slice(-12);
}

function cloneSuggestedActions(
  actions: InvestigationSuggestedAction[],
): InvestigationSuggestedAction[] {
  return actions.map((action) => ({
    ...action,
  }));
}

function cloneAccusationReviewOptions(
  suspects: InvestigationAccusationReviewOption[],
): InvestigationAccusationReviewOption[] {
  return suspects.map((suspect) => ({
    ...suspect,
  }));
}

function clonePendingInterrupt(
  pendingInterrupt?: InvestigationRuntimePendingInterrupt,
): InvestigationRuntimePendingInterrupt | undefined {
  if (!pendingInterrupt) {
    return undefined;
  }

  if (pendingInterrupt.kind === "player_choice") {
    return {
      kind: "player_choice",
      choices: cloneSuggestedActions(pendingInterrupt.choices),
    };
  }

  return {
    kind: "accusation_review",
    suspects: cloneAccusationReviewOptions(pendingInterrupt.suspects),
  };
}

function getVisibleSuspects(
  caseDefinition: CaseDefinition,
  session: InvestigationSession,
) {
  return getUnlockedCharacters(caseDefinition, session).filter((character) =>
    caseDefinition.suspectIds.includes(character.id),
  );
}

function joinReadableList(values: string[]): string {
  if (values.length === 0) {
    return "";
  }

  if (values.length === 1) {
    return values[0] ?? "";
  }

  if (values.length === 2) {
    return `${values[0]} y ${values[1]}`;
  }

  return `${values.slice(0, -1).join(", ")} y ${values.at(-1)}`;
}

function getCharacterName(
  caseDefinition: CaseDefinition,
  characterId: string,
): string {
  return (
    caseDefinition.characters.find((character) => character.id === characterId)
      ?.name ?? characterId
  );
}

function dedupeById<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  const deduped: T[] = [];

  for (const item of items) {
    if (seen.has(item.id)) {
      continue;
    }

    seen.add(item.id);
    deduped.push(item);
  }

  return deduped;
}

function getEvidenceTitlesByIds(
  caseDefinition: CaseDefinition,
  evidenceIds: string[],
): string[] {
  const evidenceMap = new Map(
    caseDefinition.evidence.map((evidence) => [evidence.id, evidence]),
  );

  return Array.from(new Set(evidenceIds))
    .map((evidenceId) => evidenceMap.get(evidenceId)?.title)
    .filter((title): title is string => Boolean(title));
}

function uniqueStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const value of values) {
    const normalized = value.trim();

    if (!normalized || seen.has(normalized)) {
      continue;
    }

    seen.add(normalized);
    result.push(normalized);
  }

  return result;
}

function sortSuggestedActionsByPriority(
  actions: InvestigationSuggestedAction[],
  priorities: Partial<Record<InvestigationSuggestedAction["kind"], number>>,
): InvestigationSuggestedAction[] {
  return [...actions].sort((left, right) => {
    const leftPriority = priorities[left.kind] ?? 99;
    const rightPriority = priorities[right.kind] ?? 99;

    if (leftPriority !== rightPriority) {
      return leftPriority - rightPriority;
    }

    return left.label.localeCompare(right.label);
  });
}

function buildBriefingSceneSemantics(
  caseDefinition: CaseDefinition,
  session: InvestigationSession,
  preparedTurn: PreparedMessageTurn,
): RuntimeSceneSemantics {
  const runtime = ensureRuntimeState(session);
  const suggestedContacts = runtime.pendingChoices
    .filter((choice) => choice.kind === "contact_character" && choice.targetId)
    .map((choice) => getCharacterName(caseDefinition, choice.targetId!))
    .slice(0, 2);
  const focusEvidenceIds =
    preparedTurn.replyRequest.runtimeContext.scene.focusEvidenceIds.length > 0
      ? preparedTurn.replyRequest.runtimeContext.scene.focusEvidenceIds
      : getUnlockedEvidence(caseDefinition, session)
          .slice(0, 2)
          .map((evidence) => evidence.id);
  const focusEvidenceTitles = getEvidenceTitlesByIds(
    caseDefinition,
    focusEvidenceIds,
  );

  return {
    kind: "briefing",
    mode: "opening_alignment",
    focusCharacterIds:
      preparedTurn.replyRequest.runtimeContext.scene.focusCharacterIds.length >
      0
        ? preparedTurn.replyRequest.runtimeContext.scene.focusCharacterIds
        : runtime.pendingChoices
            .filter(
              (choice) =>
                choice.kind === "contact_character" && choice.targetId,
            )
            .map((choice) => choice.targetId!)
            .slice(0, 2),
    focusEvidenceIds,
    promptNotes: [
      suggestedContacts.length > 0
        ? `Ordena el briefing alrededor de ${joinReadableList(suggestedContacts)}.`
        : "Ordena el briefing alrededor del siguiente contacto productivo.",
      focusEvidenceTitles.length > 0
        ? `Ancla la respuesta en ${joinReadableList(focusEvidenceTitles)}.`
        : "Ancla la respuesta en la evidencia inicial visible.",
    ],
  };
}

function buildInterrogationSceneSemantics(
  caseDefinition: CaseDefinition,
  session: InvestigationSession,
  preparedTurn: PreparedMessageTurn,
): RuntimeSceneSemantics {
  const character = preparedTurn.replyRequest.character;
  const unlockedPressure =
    preparedTurn.systemEvents.length > 0 ||
    preparedTurn.unlockedCharacters.length > 0 ||
    preparedTurn.unlockedEvidence.length > 0;
  const scene = preparedTurn.replyRequest.runtimeContext.scene;
  const focusEvidenceIds = Array.from(
    new Set([
      ...scene.focusEvidenceIds,
      ...preparedTurn.unlockedEvidence.map((evidence) => evidence.id),
    ]),
  ).slice(0, 3);
  const focusEvidenceTitles = getEvidenceTitlesByIds(
    caseDefinition,
    focusEvidenceIds,
  );
  const isSuspect = caseDefinition.suspectIds.includes(character.id);

  return {
    kind: "interrogation",
    mode: isSuspect
      ? unlockedPressure
        ? "suspect_breakthrough"
        : "suspect_pressure"
      : unlockedPressure
        ? "witness_breakthrough"
        : "witness_alignment",
    focusCharacterIds: [character.id, ...scene.focusCharacterIds].slice(0, 3),
    focusEvidenceIds,
    promptNotes: [
      `Interrogatorio activo sobre ${character.name}.`,
      isSuspect
        ? "Presiona contradicciones verificables sin regalar cierre canonico."
        : "Ordena un testimonio util y mantenelo atado a hechos visibles.",
      focusEvidenceTitles.length > 0
        ? `Cruza esta escena con ${joinReadableList(focusEvidenceTitles)}.`
        : "Si falta evidencia, dejalo claro sin inventar datos nuevos.",
    ],
  };
}

function buildFieldworkSceneSemantics(
  caseDefinition: CaseDefinition,
  session: InvestigationSession,
  preparedTurn: PreparedMessageTurn,
): RuntimeSceneSemantics {
  const runtime = ensureRuntimeState(session);
  const scene = preparedTurn.replyRequest.runtimeContext.scene;
  const activeLeads = runtime.pendingChoices
    .filter((choice) => choice.kind === "contact_character" && choice.targetId)
    .map((choice) => getCharacterName(caseDefinition, choice.targetId!))
    .slice(0, 2);
  const focusCharacterIds =
    scene.focusCharacterIds.length > 0
      ? scene.focusCharacterIds
      : runtime.pendingChoices
          .filter(
            (choice) => choice.kind === "contact_character" && choice.targetId,
          )
          .map((choice) => choice.targetId!)
          .slice(0, 2);
  const focusEvidenceIds =
    scene.focusEvidenceIds.length > 0
      ? scene.focusEvidenceIds
      : getUnlockedEvidence(caseDefinition, session)
          .slice(-2)
          .map((evidence) => evidence.id);
  const focusEvidenceTitles = getEvidenceTitlesByIds(
    caseDefinition,
    focusEvidenceIds,
  );

  return {
    kind: "fieldwork",
    mode: activeLeads.length > 1 ? "lead_prioritization" : "lead_alignment",
    focusCharacterIds,
    focusEvidenceIds,
    promptNotes: [
      activeLeads.length > 0
        ? `Ordena el trabajo de campo alrededor de ${joinReadableList(activeLeads)}.`
        : "Ordena el trabajo de campo alrededor del frente mas productivo ya visible.",
      focusEvidenceTitles.length > 0
        ? `Ata la respuesta a ${joinReadableList(focusEvidenceTitles)}.`
        : "Ata la respuesta a la pista visible mas fresca.",
      "No conviertas fieldwork en una acusacion cerrada.",
    ],
  };
}

function buildAnalysisSceneSemantics(
  caseDefinition: CaseDefinition,
  session: InvestigationSession,
  preparedTurn: PreparedMessageTurn,
): RuntimeSceneSemantics {
  const runtime = ensureRuntimeState(session);
  const scene = preparedTurn.replyRequest.runtimeContext.scene;
  const visibleSuspects = getVisibleSuspects(caseDefinition, session)
    .sort(
      (left, right) =>
        (runtime.suspicionByCharacter[right.id] ?? 0) -
        (runtime.suspicionByCharacter[left.id] ?? 0),
    )
    .slice(0, 3);
  const focusCharacterIds =
    scene.focusCharacterIds.length > 0
      ? scene.focusCharacterIds
      : visibleSuspects.map((suspect) => suspect.id);
  const focusEvidenceIds = uniqueStrings([
    ...scene.focusEvidenceIds,
    ...getUnlockedEvidence(caseDefinition, session)
      .slice(-3)
      .map((evidence) => evidence.id),
  ]).slice(0, 3);
  const focusEvidenceTitles = getEvidenceTitlesByIds(
    caseDefinition,
    focusEvidenceIds,
  );
  const visibleSuspectNames = visibleSuspects.map((suspect) => suspect.name);
  const accusationReady = runtime.pendingChoices.some(
    (choice) => choice.kind === "submit_accusation",
  );

  return {
    kind: "analysis",
    mode: accusationReady ? "theory_consolidation" : "theory_gap_scan",
    focusCharacterIds,
    focusEvidenceIds,
    promptNotes: [
      visibleSuspectNames.length > 0
        ? `Cruza la teoria sobre ${joinReadableList(visibleSuspectNames)}.`
        : "Cruza la teoria sobre las contradicciones visibles.",
      accusationReady
        ? "Si la teoria cierra, tensala sin dictar veredicto."
        : "Si la teoria no cierra, marca la pieza faltante con precision.",
      focusEvidenceTitles.length > 0
        ? `Sostene el analisis en ${joinReadableList(focusEvidenceTitles)}.`
        : "Sostene el analisis en evidencia ya visible.",
    ],
  };
}

function buildAccusationMessageSceneSemantics(
  caseDefinition: CaseDefinition,
  session: InvestigationSession,
  preparedTurn: PreparedMessageTurn,
): RuntimeSceneSemantics {
  const visibleSuspects = getVisibleSuspects(caseDefinition, session);
  const focusEvidenceIds =
    preparedTurn.replyRequest.runtimeContext.scene.focusEvidenceIds.length > 0
      ? preparedTurn.replyRequest.runtimeContext.scene.focusEvidenceIds
      : getUnlockedEvidence(caseDefinition, session)
          .slice(-2)
          .map((evidence) => evidence.id);
  const focusEvidenceTitles = getEvidenceTitlesByIds(
    caseDefinition,
    focusEvidenceIds,
  );
  const visibleSuspectNames = visibleSuspects
    .slice(0, 2)
    .map((suspect) => suspect.name);
  const accusationReady =
    visibleSuspects.length >= 2 && session.unlockedEvidenceIds.length >= 3;

  return {
    kind: "accusation",
    mode: accusationReady ? "theory_pressure" : "theory_alignment",
    focusCharacterIds:
      preparedTurn.replyRequest.runtimeContext.scene.focusCharacterIds.length >
      0
        ? preparedTurn.replyRequest.runtimeContext.scene.focusCharacterIds
        : visibleSuspects.slice(0, 3).map((suspect) => suspect.id),
    focusEvidenceIds,
    promptNotes: [
      accusationReady
        ? "Tensa una teoria concreta sin cerrar el caso fuera de canon."
        : "Marca con precision lo que todavia falta antes de acusar.",
      visibleSuspectNames.length > 0
        ? `Sospechosos en foco: ${joinReadableList(visibleSuspectNames)}.`
        : "No abras sospechosos nuevos fuera de lo ya visible.",
      focusEvidenceTitles.length > 0
        ? `Sostene la respuesta en ${joinReadableList(focusEvidenceTitles)}.`
        : "Sostene la respuesta en contradicciones ya visibles.",
    ],
  };
}

function scopePreparedTurnForScene(
  caseDefinition: CaseDefinition,
  preparedTurn: PreparedMessageTurn,
  semantics: RuntimeSceneSemantics,
): PreparedMessageTurn {
  const relationshipTargetIds =
    preparedTurn.replyRequest.relationshipContext.map(
      (relationship) => relationship.targetCharacterId,
    );
  const allowedCharacterIds = new Set([
    preparedTurn.replyRequest.character.id,
    ...semantics.focusCharacterIds,
    ...relationshipTargetIds,
  ]);
  const scopedCharacters = dedupeById([
    preparedTurn.replyRequest.character,
    ...preparedTurn.replyRequest.unlockedCharacters.filter((character) =>
      allowedCharacterIds.has(character.id),
    ),
  ]).slice(0, 4);
  const scopedEvidence = dedupeById(
    preparedTurn.replyRequest.unlockedEvidence.filter((evidence) =>
      semantics.focusEvidenceIds.includes(evidence.id),
    ),
  );
  const fallbackEvidence =
    scopedEvidence.length > 0
      ? scopedEvidence
      : preparedTurn.replyRequest.unlockedEvidence.slice(-2);
  const scopedScene = {
    ...preparedTurn.replyRequest.runtimeContext.scene,
    focusCharacterIds: scopedCharacters.map((character) => character.id),
    focusEvidenceIds: fallbackEvidence.map((evidence) => evidence.id),
  };
  const scopedRelationshipContext =
    preparedTurn.replyRequest.relationshipContext.filter(
      (relationship) =>
        relationship.targetCharacterId ===
          preparedTurn.replyRequest.character.id ||
        allowedCharacterIds.has(relationship.targetCharacterId),
    );

  return {
    ...preparedTurn,
    replyRequest: {
      ...preparedTurn.replyRequest,
      runtimeContext: {
        ...preparedTurn.replyRequest.runtimeContext,
        scene: scopedScene,
      },
      unlockedCharacters: scopedCharacters,
      unlockedEvidence: fallbackEvidence,
      relationshipContext: scopedRelationshipContext,
    },
  };
}

function mergeSceneDialoguePolicy(
  basePolicy: CharacterDialoguePolicy | undefined,
  scenePolicy: Omit<RuntimeScenePromptPolicy, "threadLimit" | "noteLimit">,
): CharacterDialoguePolicy {
  return {
    objectives: uniqueStrings([
      ...(scenePolicy.objectives ?? []),
      ...(basePolicy?.objectives ?? []),
    ]),
    allowedTopics: uniqueStrings([
      ...(scenePolicy.allowedTopics ?? []),
      ...(basePolicy?.allowedTopics ?? []),
    ]),
    forbiddenTopics: uniqueStrings([
      ...(scenePolicy.forbiddenTopics ?? []),
      ...(basePolicy?.forbiddenTopics ?? []),
    ]),
    deflectionTopics: uniqueStrings([
      ...(scenePolicy.deflectionTopics ?? []),
      ...(basePolicy?.deflectionTopics ?? []),
    ]),
  };
}

function buildBriefingScenePromptPolicy(
  caseDefinition: CaseDefinition,
  preparedTurn: PreparedMessageTurn,
  semantics: RuntimeSceneSemantics,
): RuntimeScenePromptPolicy {
  const focusCharacters = semantics.focusCharacterIds
    .map((characterId) => getCharacterName(caseDefinition, characterId))
    .slice(0, 2);
  const focusEvidenceTitles = getEvidenceTitlesByIds(
    caseDefinition,
    semantics.focusEvidenceIds,
  );

  return {
    objectives: [
      "Ordenar el siguiente frente operativo con personajes y evidencia ya visibles.",
      "Priorizar contactos productivos antes de empujar una acusacion.",
    ],
    allowedTopics: [
      ...focusCharacters.map((name) => `Contacto operativo: ${name}.`),
      ...focusEvidenceTitles.map((title) => `Evidencia visible: ${title}.`),
    ],
    forbiddenTopics: [
      "No presentar una acusacion como si el caso ya estuviera resuelto.",
      "No abrir sospechosos, pruebas o desbloqueos fuera de lo visible.",
    ],
    deflectionTopics: [
      preparedTurn.replyRequest.character.id === INVESTIGATION_COMPANION_ID
        ? "Si falta base, redirigi al siguiente contacto o a la evidencia inicial."
        : "Si falta base, redirigi a un frente verificable ya visible.",
    ],
    threadLimit: 4,
    noteLimit: 5,
  };
}

function buildInterrogationScenePromptPolicy(
  caseDefinition: CaseDefinition,
  preparedTurn: PreparedMessageTurn,
  semantics: RuntimeSceneSemantics,
): RuntimeScenePromptPolicy {
  const character = preparedTurn.replyRequest.character;
  const isSuspect = caseDefinition.suspectIds.includes(character.id);
  const focusEvidenceTitles = getEvidenceTitlesByIds(
    caseDefinition,
    semantics.focusEvidenceIds,
  );

  return {
    objectives: isSuspect
      ? [
          "Presionar contradicciones verificables sin convertir la escena en una confesion canonica.",
          `Mantener la tension sobre ${character.name} usando solo piezas visibles.`,
        ]
      : [
          "Ordenar un testimonio util y verificable sin inflarlo a certeza.",
          `Separar lo que ${character.name} vio de lo que todavia es inferencia.`,
        ],
    allowedTopics: focusEvidenceTitles.map(
      (title) => `Cruce permitido: ${title}.`,
    ),
    forbiddenTopics: isSuspect
      ? [
          "No confirmar autoria, motivo final ni cierre del caso.",
          "No inventar evidencia, coartadas o confesiones.",
        ]
      : [
          "No transformar un testimonio en prueba concluyente.",
          "No acusar ni absolver a terceros sin evidencia visible.",
        ],
    deflectionTopics: [
      isSuspect
        ? "Si falta base, redirigi a contradicciones visibles o evidencia pendiente."
        : "Si falta precision, redirigi a hechos visibles y piezas por cruzar.",
    ],
    threadLimit: 4,
    noteLimit: 5,
  };
}

function buildAccusationScenePromptPolicy(
  caseDefinition: CaseDefinition,
  semantics: RuntimeSceneSemantics,
): RuntimeScenePromptPolicy {
  const focusCharacters = semantics.focusCharacterIds
    .map((characterId) => getCharacterName(caseDefinition, characterId))
    .slice(0, 3);
  const focusEvidenceTitles = getEvidenceTitlesByIds(
    caseDefinition,
    semantics.focusEvidenceIds,
  );
  const accusationReady = semantics.mode === "theory_pressure";

  return {
    objectives: accusationReady
      ? [
          "Tensar la teoria principal usando solo contradicciones visibles.",
          "Dejar claro que sostiene o debilita la acusacion sin dictar veredicto final.",
        ]
      : [
          "Marcar con precision que pieza falta antes de acusar.",
          "Mantener la teoria en revision sin cerrar culpabilidad.",
        ],
    allowedTopics: [
      ...focusCharacters.map((name) => `Sospechoso visible: ${name}.`),
      ...focusEvidenceTitles.map((title) => `Pieza de teoria: ${title}.`),
    ],
    forbiddenTopics: [
      "No dictar condena, confesion ni cierre de caso fuera del resultado canonico.",
      "No introducir sospechosos, pruebas o veredictos fuera de lo visible.",
    ],
    deflectionTopics: [
      accusationReady
        ? "Si la teoria no cierra sola, redirigi a la contradiccion mas fuerte que sigue abierta."
        : "Si el jugador acelera la acusacion, redirigi a la pieza faltante o al cruce pendiente.",
    ],
    threadLimit: 3,
    noteLimit: 4,
  };
}

function buildFieldworkScenePromptPolicy(
  caseDefinition: CaseDefinition,
  semantics: RuntimeSceneSemantics,
): RuntimeScenePromptPolicy {
  const focusCharacters = semantics.focusCharacterIds
    .map((characterId) => getCharacterName(caseDefinition, characterId))
    .slice(0, 2);
  const focusEvidenceTitles = getEvidenceTitlesByIds(
    caseDefinition,
    semantics.focusEvidenceIds,
  );

  return {
    objectives: [
      "Ordenar los frentes abiertos y priorizar el siguiente lead verificable.",
      "Mantener el trabajo de campo atado a evidencia ya desbloqueada.",
    ],
    allowedTopics: [
      ...focusCharacters.map((name) => `Lead visible: ${name}.`),
      ...focusEvidenceTitles.map((title) => `Pista operativa: ${title}.`),
    ],
    forbiddenTopics: [
      "No presentar trabajo de campo como una acusacion cerrada.",
      "No abrir sospechosos, pruebas o resultados fuera de lo visible.",
    ],
    deflectionTopics: [
      "Si falta base, redirigi al lead o a la evidencia mas productiva ya visible.",
    ],
    threadLimit: 4,
    noteLimit: 5,
  };
}

function buildAnalysisScenePromptPolicy(
  caseDefinition: CaseDefinition,
  semantics: RuntimeSceneSemantics,
): RuntimeScenePromptPolicy {
  const focusCharacters = semantics.focusCharacterIds
    .map((characterId) => getCharacterName(caseDefinition, characterId))
    .slice(0, 3);
  const focusEvidenceTitles = getEvidenceTitlesByIds(
    caseDefinition,
    semantics.focusEvidenceIds,
  );
  const accusationReady = semantics.mode === "theory_consolidation";

  return {
    objectives: accusationReady
      ? [
          "Cruzar evidencia, tiempos y sospechosos antes de sostener una acusacion.",
          "Si la teoria ya cierra, tensarla sin convertirla en veredicto final.",
        ]
      : [
          "Detectar la pieza que falta antes de acusar.",
          "Ordenar sospechosos y evidencia sin sobreactuar certeza.",
        ],
    allowedTopics: [
      ...focusCharacters.map((name) => `Sospechoso en tablero: ${name}.`),
      ...focusEvidenceTitles.map((title) => `Pieza para cruzar: ${title}.`),
    ],
    forbiddenTopics: [
      "No presentar una teoria como condena final.",
      "No inventar prueba, motivo o confesiones.",
    ],
    deflectionTopics: [
      accusationReady
        ? "Si el jugador busca condena, redirigi a la contradiccion mas fuerte ya visible."
        : "Si la teoria no cierra, redirigi a la pieza faltante o al siguiente cruce necesario.",
    ],
    threadLimit: 4,
    noteLimit: 5,
  };
}

function buildScenePromptPolicy(
  sceneKind: SemanticSceneFlowKind,
  caseDefinition: CaseDefinition,
  preparedTurn: PreparedMessageTurn,
  semantics: RuntimeSceneSemantics,
): RuntimeScenePromptPolicy {
  if (sceneKind === "briefing") {
    return buildBriefingScenePromptPolicy(
      caseDefinition,
      preparedTurn,
      semantics,
    );
  }

  if (sceneKind === "fieldwork") {
    return buildFieldworkScenePromptPolicy(caseDefinition, semantics);
  }

  if (sceneKind === "interrogation") {
    return buildInterrogationScenePromptPolicy(
      caseDefinition,
      preparedTurn,
      semantics,
    );
  }

  if (sceneKind === "analysis") {
    return buildAnalysisScenePromptPolicy(caseDefinition, semantics);
  }

  return buildAccusationScenePromptPolicy(caseDefinition, semantics);
}

function buildAnalysisAccusationSceneSemantics(
  caseDefinition: CaseDefinition,
  session: InvestigationSession,
  accusationInput: AccusationInput,
  accusationResult: AccusationResult,
): RuntimeSceneSemantics {
  const reopenedSuspectIds = uniqueStrings([
    accusationInput.suspectId,
    ...accusationResult.unlockedCharacters
      .filter((character) => caseDefinition.suspectIds.includes(character.id))
      .map((character) => character.id),
  ]).slice(0, 3);
  const reopenedSuspectNames = reopenedSuspectIds.map((characterId) =>
    getCharacterName(caseDefinition, characterId),
  );
  const focusEvidenceIds = uniqueStrings([
    ...accusationResult.unlockedEvidence.map((evidence) => evidence.id),
    ...getUnlockedEvidence(caseDefinition, session)
      .slice(-2)
      .map((evidence) => evidence.id),
  ]).slice(0, 3);
  const focusEvidenceTitles = getEvidenceTitlesByIds(
    caseDefinition,
    focusEvidenceIds,
  );

  return {
    kind: "analysis",
    mode: "theory_reopened",
    focusCharacterIds: reopenedSuspectIds,
    focusEvidenceIds,
    promptNotes: [
      `Analisis reabierto tras acusar a ${getCharacterName(caseDefinition, accusationInput.suspectId)}.`,
      reopenedSuspectNames.length > 1
        ? `Nuevo frente sobre ${joinReadableList(reopenedSuspectNames)}.`
        : "La teoria necesita otro cruce antes de cerrar.",
      focusEvidenceTitles.length > 0
        ? `Sostene el nuevo cruce en ${joinReadableList(focusEvidenceTitles)}.`
        : "Sostene el nuevo cruce en evidencia ya visible.",
    ],
  };
}

function buildResolutionAccusationSceneSemantics(
  caseDefinition: CaseDefinition,
  session: InvestigationSession,
  accusationInput: AccusationInput,
  accusationResult: AccusationResult,
): RuntimeSceneSemantics {
  const suspectName = getCharacterName(
    caseDefinition,
    accusationInput.suspectId,
  );
  const focusEvidenceIds = getUnlockedEvidence(caseDefinition, session)
    .slice(-2)
    .map((evidence) => evidence.id);
  const focusEvidenceTitles = getEvidenceTitlesByIds(
    caseDefinition,
    focusEvidenceIds,
  );

  return {
    kind: "resolution",
    mode: "case_closed",
    focusCharacterIds: [accusationInput.suspectId],
    focusEvidenceIds,
    promptNotes: [
      `Caso cerrado sobre ${suspectName}.`,
      "Sostene el cierre en el outcome canonico confirmado.",
      focusEvidenceTitles.length > 0
        ? `El cierre queda anclado en ${joinReadableList(focusEvidenceTitles)}.`
        : `El cierre queda anclado en ${accusationResult.summary}.`,
    ],
  };
}

function scopePreparedTurnPolicyForScene(
  sceneKind: SemanticSceneFlowKind,
  caseDefinition: CaseDefinition,
  preparedTurn: PreparedMessageTurn,
  semantics: RuntimeSceneSemantics,
): PreparedMessageTurn {
  const scenePolicy = buildScenePromptPolicy(
    sceneKind,
    caseDefinition,
    preparedTurn,
    semantics,
  );
  const scopedNotes = summarizeJournal(
    preparedTurn.replyRequest.notes.slice(-scenePolicy.noteLimit),
    semantics.promptNotes,
  ).slice(-scenePolicy.noteLimit);

  return {
    ...preparedTurn,
    replyRequest: {
      ...preparedTurn.replyRequest,
      runtimeContext: {
        ...preparedTurn.replyRequest.runtimeContext,
        scene: {
          ...preparedTurn.replyRequest.runtimeContext.scene,
          objective: [
            preparedTurn.replyRequest.runtimeContext.scene.objective,
            semantics.promptNotes[0],
          ]
            .filter(Boolean)
            .join(" "),
        },
      },
      recentThreadMessages:
        preparedTurn.replyRequest.recentThreadMessages.slice(
          -scenePolicy.threadLimit,
        ),
      notes: scopedNotes,
      dialoguePolicy: mergeSceneDialoguePolicy(
        preparedTurn.replyRequest.dialoguePolicy,
        scenePolicy,
      ),
    },
  };
}

function getPlayerContactCounts(
  session: InvestigationSession,
): Map<string, number> {
  const counts = new Map<string, number>();

  for (const message of session.messages) {
    if (
      message.author !== "player" ||
      !message.characterId ||
      message.characterId === INVESTIGATION_COMPANION_ID
    ) {
      continue;
    }

    counts.set(message.characterId, (counts.get(message.characterId) ?? 0) + 1);
  }

  return counts;
}

function getLastPlayerContactCharacterId(
  session: InvestigationSession,
): string | undefined {
  return [...session.messages]
    .reverse()
    .find(
      (message) =>
        message.author === "player" &&
        message.characterId &&
        message.characterId !== INVESTIGATION_COMPANION_ID,
    )?.characterId;
}

function selectSuggestedContactCharacter(
  caseDefinition: CaseDefinition,
  session: InvestigationSession,
  runtime: InvestigationRuntimeState,
  candidates: CaseDefinition["characters"],
) {
  const playerContactCounts = getPlayerContactCounts(session);
  const lastPlayerContactCharacterId = getLastPlayerContactCharacterId(session);

  return [...candidates].sort((left, right) => {
    const leftCount = playerContactCounts.get(left.id) ?? 0;
    const rightCount = playerContactCounts.get(right.id) ?? 0;

    if (leftCount !== rightCount) {
      return leftCount - rightCount;
    }

    const leftSuspicion = runtime.suspicionByCharacter[left.id] ?? 0;
    const rightSuspicion = runtime.suspicionByCharacter[right.id] ?? 0;

    if (runtime.phase === "analysis" && leftSuspicion !== rightSuspicion) {
      return rightSuspicion - leftSuspicion;
    }

    const leftIsLastContact = left.id === lastPlayerContactCharacterId ? 1 : 0;
    const rightIsLastContact =
      right.id === lastPlayerContactCharacterId ? 1 : 0;

    if (leftIsLastContact !== rightIsLastContact) {
      return leftIsLastContact - rightIsLastContact;
    }

    const leftIsSuspect = caseDefinition.suspectIds.includes(left.id) ? 1 : 0;
    const rightIsSuspect = caseDefinition.suspectIds.includes(right.id) ? 1 : 0;

    if (runtime.phase === "fieldwork" && leftIsSuspect !== rightIsSuspect) {
      return leftIsSuspect - rightIsSuspect;
    }

    if (runtime.phase === "analysis" && leftIsSuspect !== rightIsSuspect) {
      return rightIsSuspect - leftIsSuspect;
    }

    return 0;
  })[0];
}

function buildPendingChoices(
  caseDefinition: CaseDefinition,
  session: InvestigationSession,
  runtime: InvestigationRuntimeState,
): InvestigationSuggestedAction[] {
  if (runtime.phase === "resolution") {
    return [];
  }

  const unlockedCharacters = getUnlockedCharacters(
    caseDefinition,
    session,
  ).filter(
    (character) =>
      character.id !== INVESTIGATION_COMPANION_ID &&
      character.id !== runtime.activeCharacterId,
  );
  const unlockedEvidence = getUnlockedEvidence(caseDefinition, session);
  const visibleSuspects = getVisibleSuspects(caseDefinition, session);
  const choices: InvestigationSuggestedAction[] = [];
  const suggestedContact = selectSuggestedContactCharacter(
    caseDefinition,
    session,
    runtime,
    unlockedCharacters,
  );
  const latestEvidence = unlockedEvidence.at(-1);
  const accusationAvailable =
    visibleSuspects.length >= 2 && session.unlockedEvidenceIds.length >= 3;

  if (suggestedContact) {
    choices.push({
      id: `choice-contact:${suggestedContact.id}`,
      kind: "contact_character",
      targetId: suggestedContact.id,
      label:
        runtime.phase === "briefing"
          ? `Abrir primer frente con ${suggestedContact.name}`
          : runtime.phase === "fieldwork"
            ? `Abrir frente con ${suggestedContact.name}`
            : runtime.phase === "interrogation"
              ? `Cambiar foco a ${suggestedContact.name}`
              : runtime.phase === "accusation"
                ? `Volver sobre ${suggestedContact.name}`
                : runtime.phase === "analysis"
                  ? `Presionar a ${suggestedContact.name}`
                  : `Hablar con ${suggestedContact.name}`,
      rationale:
        runtime.phase === "briefing"
          ? `Salir del briefing con una primera hipotesis operativa junto a ${suggestedContact.name}.`
          : runtime.phase === "fieldwork"
            ? `Mover una pista nueva con ${suggestedContact.name} y conectarla con lo ya visible.`
            : runtime.phase === "interrogation"
              ? `Cambiar de interrogatorio para contrastar la contradiccion que acaba de abrirse.`
              : runtime.phase === "accusation"
                ? `Volver a tensar la teoria con ${suggestedContact.name} antes de acusar.`
                : runtime.phase === "analysis"
                  ? `Volver sobre ${suggestedContact.name} para cerrar una contradiccion operativa.`
                  : `Conocer su perspectiva como ${suggestedContact.role.toLowerCase()}.`,
    });
  }

  if (latestEvidence) {
    choices.push({
      id: `choice-evidence:${latestEvidence.id}`,
      kind: "review_evidence",
      targetId: latestEvidence.id,
      label:
        runtime.phase === "briefing"
          ? `Anclar briefing en ${latestEvidence.title}`
          : runtime.phase === "fieldwork"
            ? `Anclar pista en ${latestEvidence.title}`
            : runtime.phase === "interrogation"
              ? `Cruzar escena con ${latestEvidence.title}`
              : runtime.phase === "accusation"
                ? `Blindar teoria con ${latestEvidence.title}`
                : runtime.phase === "analysis"
                  ? `Cruzar ${latestEvidence.title}`
                  : `Revisar ${latestEvidence.title}`,
      rationale:
        runtime.phase === "briefing"
          ? "Usar la evidencia inicial para salir del briefing con foco claro."
          : runtime.phase === "fieldwork"
            ? "Usar la pista mas fresca para abrir un frente productivo."
            : runtime.phase === "interrogation"
              ? "Cruzar la escena recien abierta con una prueba ya visible antes de seguir presionando."
              : runtime.phase === "accusation"
                ? "Blindar la teoria con una pieza verificable antes de sostener la acusacion."
                : runtime.phase === "analysis"
                  ? "Cruzar la pieza mas reciente con la teoria antes de acusar."
                  : "Cruzar la ultima pista desbloqueada con tu teoria actual.",
    });
  }

  if (accusationAvailable && runtime.phase !== "fieldwork") {
    const accusationChoice = {
      id: "choice-accusation",
      kind: "submit_accusation",
      label:
        runtime.phase === "analysis"
          ? "Tensar teoria principal"
          : runtime.phase === "accusation"
            ? "Sostener acusacion"
            : "Probar una acusacion",
      rationale:
        runtime.phase === "analysis"
          ? "La escena ya esta en modo analisis y hay base suficiente para probar una teoria."
          : runtime.phase === "accusation"
            ? "La escena ya esta orientada a sostener una acusacion con lo que se ve en tablero."
            : "Ya hay suficientes contradicciones y sospechosos visibles para tensionar una teoria.",
    } satisfies InvestigationSuggestedAction;

    if (runtime.phase === "analysis" && session.status === "partial") {
      choices.unshift(accusationChoice);
    } else {
      choices.push(accusationChoice);
    }
  }

  if (runtime.phase === "fieldwork") {
    return choices
      .filter((choice) => choice.kind !== "submit_accusation")
      .slice(0, 2);
  }

  if (runtime.phase === "briefing") {
    return sortSuggestedActionsByPriority(choices, {
      contact_character: 0,
      review_evidence: 1,
      submit_accusation: 2,
    }).slice(0, 2);
  }

  if (runtime.phase === "interrogation") {
    return sortSuggestedActionsByPriority(choices, {
      review_evidence: 0,
      contact_character: 1,
      submit_accusation: 2,
    }).slice(0, 3);
  }

  if (runtime.phase === "analysis") {
    return choices
      .sort((left, right) => {
        const leftPriority =
          left.kind === "submit_accusation" && session.status === "partial"
            ? 0
            : left.kind === "review_evidence"
              ? 1
              : left.kind === "contact_character"
                ? 2
                : 3;
        const rightPriority =
          right.kind === "submit_accusation" && session.status === "partial"
            ? 0
            : right.kind === "review_evidence"
              ? 1
              : right.kind === "contact_character"
                ? 2
                : 3;

        return leftPriority - rightPriority;
      })
      .slice(0, 3);
  }

  if (runtime.phase === "accusation") {
    return sortSuggestedActionsByPriority(choices, {
      submit_accusation: 0,
      review_evidence: 1,
      contact_character: 2,
    }).slice(0, 3);
  }

  return choices.slice(0, 3);
}

function buildAccusationReviewOptions(
  caseDefinition: CaseDefinition,
  session: InvestigationSession,
): InvestigationAccusationReviewOption[] {
  return getVisibleSuspects(caseDefinition, session).map((suspect) => ({
    suspectId: suspect.id,
    label: `Acusar a ${suspect.name}`,
    rationale: `Podes tensar una teoria concreta sobre ${suspect.name} con la evidencia ya visible.`,
  }));
}

function buildPlayerChoiceInterrupt(
  runtime: InvestigationRuntimeState,
): InvestigationRuntimePlayerChoiceInterrupt {
  return {
    kind: "player_choice",
    choices: cloneSuggestedActions(runtime.pendingChoices),
  };
}

function buildAccusationReviewInterrupt(
  caseDefinition: CaseDefinition,
  session: InvestigationSession,
): InvestigationRuntimeAccusationReviewInterrupt {
  return {
    kind: "accusation_review",
    suspects: buildAccusationReviewOptions(caseDefinition, session),
  };
}

function applyResolvedPlayerChoiceInterrupt(
  caseDefinition: CaseDefinition,
  session: InvestigationSession,
  choice: InvestigationSuggestedAction,
  lastSceneSummary: string | undefined,
  journalAdditions: string[],
): InvestigationRuntimeState {
  const previous = ensureRuntimeState(session);
  const sceneContext = resolveInvestigationRuntimeScene(
    caseDefinition,
    session,
    {
      action: "player_choice",
      choice,
    },
  );

  const runtime: InvestigationRuntimeState = {
    threadId: session.id,
    phase: sceneContext.phase,
    turn: previous.turn + 1,
    currentSceneId: sceneContext.currentSceneId,
    journal: summarizeJournal(previous.journal, journalAdditions),
    pendingChoices: [],
    trustByCharacter: { ...previous.trustByCharacter },
    suspicionByCharacter: { ...previous.suspicionByCharacter },
    ...(sceneContext.activeCharacterId
      ? { activeCharacterId: sceneContext.activeCharacterId }
      : {}),
    ...(lastSceneSummary ? { lastSceneSummary } : {}),
  };

  runtime.pendingChoices = buildPendingChoices(
    caseDefinition,
    session,
    runtime,
  );

  return runtime;
}

function applyContactCharacterChoiceInterrupt(
  caseDefinition: CaseDefinition,
  session: InvestigationSession,
  choice: InvestigationSuggestedAction,
): InvestigationRuntimeState {
  if (choice.kind !== "contact_character" || !choice.targetId) {
    throw new Error("Contact character flow requires a character target.");
  }

  const characterMap = new Map(
    caseDefinition.characters.map((character) => [character.id, character]),
  );
  const characterName =
    characterMap.get(choice.targetId)?.name ?? choice.targetId;

  return applyResolvedPlayerChoiceInterrupt(
    caseDefinition,
    session,
    choice,
    `Abriste una nueva linea con ${characterName}.`,
    [
      `Decidiste ${choice.label.toLowerCase()}.`,
      `Escena preparada con ${characterName} como foco principal.`,
    ],
  );
}

function applyReviewEvidenceChoiceInterrupt(
  caseDefinition: CaseDefinition,
  session: InvestigationSession,
  choice: InvestigationSuggestedAction,
): InvestigationRuntimeState {
  if (choice.kind !== "review_evidence" || !choice.targetId) {
    throw new Error("Review evidence flow requires an evidence target.");
  }

  const evidenceMap = new Map(
    caseDefinition.evidence.map((evidence) => [evidence.id, evidence]),
  );
  const evidenceTitle =
    evidenceMap.get(choice.targetId)?.title ?? choice.targetId;

  return applyResolvedPlayerChoiceInterrupt(
    caseDefinition,
    session,
    choice,
    `Pasaste a revisar ${evidenceTitle} para tensar la teoria.`,
    [
      `Decidiste ${choice.label.toLowerCase()}.`,
      `Revisar ${evidenceTitle} pasa a ser la siguiente jugada operativa.`,
    ],
  );
}

function applySubmitAccusationChoiceInterrupt(
  caseDefinition: CaseDefinition,
  session: InvestigationSession,
  choice: InvestigationSuggestedAction,
): InvestigationRuntimeState {
  if (choice.kind !== "submit_accusation") {
    throw new Error("Submit accusation flow requires an accusation choice.");
  }

  return applyResolvedPlayerChoiceInterrupt(
    caseDefinition,
    session,
    choice,
    "Decidiste tensionar una acusacion con la evidencia ya visible.",
    [
      `Decidiste ${choice.label.toLowerCase()}.`,
      "El runtime quedo alineado para probar una acusacion.",
    ],
  );
}

function ensureSelectedPlayerChoice(
  choice: InvestigationSuggestedAction | null,
): InvestigationSuggestedAction {
  if (!choice) {
    throw new Error("Player choice flow requires a selected runtime choice.");
  }

  return choice;
}

function ensureSelectedAccusationReviewOption(
  suspect: InvestigationAccusationReviewOption | null,
): InvestigationAccusationReviewOption {
  if (!suspect) {
    throw new Error("Accusation review flow requires a selected suspect.");
  }

  return suspect;
}

function toRuntimeAction(
  action: GraphAction,
): "synchronize" | "message" | "accusation" {
  if (
    action === "message" ||
    action === "accusation" ||
    action === "synchronize"
  ) {
    return action;
  }

  return "synchronize";
}

function createPlayerChoiceResolutionSubgraph(
  kind: InvestigationSuggestedAction["kind"],
  applyNodeName: string,
  completeNodeName: string,
  applyChoice: (
    caseDefinition: CaseDefinition,
    session: InvestigationSession,
    choice: InvestigationSuggestedAction,
  ) => InvestigationRuntimeState,
  completedStage: string,
) {
  return new StateGraph(RuntimeState)
    .addNode(applyNodeName, async (state) => {
      const selectedChoice = ensureSelectedPlayerChoice(
        state.playerChoiceResult,
      );

      if (selectedChoice.kind !== kind) {
        throw new Error(
          `Player choice flow ${kind} received ${selectedChoice.kind}.`,
        );
      }

      return {
        session: {
          ...state.session,
          runtime: applyChoice(
            state.caseDefinition,
            state.session,
            selectedChoice,
          ),
        },
        playerChoiceResult: {
          ...selectedChoice,
        },
        playerChoiceRoute: selectedChoice.kind,
        playerChoiceStage: `${selectedChoice.kind}:runtime_applied`,
      };
    })
    .addNode(completeNodeName, async () => {
      return {
        playerChoiceStage: completedStage,
      };
    })
    .addEdge(START, applyNodeName)
    .addEdge(applyNodeName, completeNodeName)
    .addEdge(completeNodeName, END)
    .compile({
      name: `player_choice_${kind}_flow`,
    });
}

function ensureRuntimeState(
  session: InvestigationSession,
): InvestigationRuntimeState {
  const base = session.runtime ?? createInitialRuntimeState(session);
  const pendingInterrupt = clonePendingInterrupt(base.pendingInterrupt);

  return {
    threadId: base.threadId || session.id,
    phase: base.phase,
    turn: base.turn,
    currentSceneId: base.currentSceneId,
    journal: [...base.journal],
    pendingChoices: cloneSuggestedActions(base.pendingChoices),
    ...(pendingInterrupt ? { pendingInterrupt } : {}),
    trustByCharacter: { ...base.trustByCharacter },
    suspicionByCharacter: { ...base.suspicionByCharacter },
    ...(base.activeCharacterId
      ? { activeCharacterId: base.activeCharacterId }
      : {}),
    ...(base.lastSceneSummary
      ? { lastSceneSummary: base.lastSceneSummary }
      : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function getCheckpointNamespaceValue(checkpointNs?: string): string {
  return checkpointNs ?? "";
}

function isForkCheckpointNamespace(checkpointNs: string): boolean {
  return checkpointNs.startsWith("fork:");
}

function getForkSourceCheckpointNs(
  metadata: Record<string, unknown>,
): string | undefined {
  const candidate = metadata[FORK_SOURCE_CHECKPOINT_NS_KEY];

  return typeof candidate === "string" ? candidate : undefined;
}

function getForkSourceCheckpointId(
  metadata: Record<string, unknown>,
): string | undefined {
  const candidate = metadata[FORK_SOURCE_CHECKPOINT_ID_KEY];

  return typeof candidate === "string" && candidate ? candidate : undefined;
}

function isSceneFlowKind(value: unknown): value is SceneFlowKind {
  return (
    value === "briefing" ||
    value === "fieldwork" ||
    value === "interrogation" ||
    value === "analysis" ||
    value === "accusation" ||
    value === "resolution"
  );
}

function extractCheckpointRuntimeTurn(
  checkpoint: Pick<InvestigationRuntimeAuditCheckpoint, "channelValues">,
): number | undefined {
  const sessionValue = checkpoint.channelValues.session;

  if (
    !isRecord(sessionValue) ||
    !("runtime" in sessionValue) ||
    !isRecord(sessionValue.runtime)
  ) {
    return undefined;
  }

  return typeof sessionValue.runtime.turn === "number"
    ? sessionValue.runtime.turn
    : undefined;
}

function createRuntimeAuditWorkerRun(
  checkpoint: InvestigationRuntimeAuditCheckpoint,
  sceneKind: SceneFlowKind,
): RuntimeAuditWorkerRunAccumulator {
  const runtimeTurn = extractCheckpointRuntimeTurn(checkpoint);

  return {
    startCheckpointId: checkpoint.checkpointId,
    endCheckpointId: checkpoint.checkpointId,
    sceneKind,
    checkpointCount: 0,
    completed: false,
    workerSelected: false,
    workerSkipped: false,
    workerCallCount: 0,
    ...(typeof runtimeTurn === "number" ? { runtimeTurn } : {}),
  };
}

function roundWorkerTelemetryRatio(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function formatSceneKindList(sceneKinds: SceneFlowKind[]): string {
  return sceneKinds.join(", ");
}

function summarizeWorkerSceneMetricStrategy(
  metric: RuntimeAuditWorkerSceneMetricAccumulator,
): Pick<
  InvestigationRuntimeAuditWorkerSceneMetric,
  | "averageWorkerCallCount"
  | "workerSelectionRate"
  | "workerSkipRate"
  | "recommendedStrategy"
  | "recommendedStrategyConfidence"
  | "recommendedStrategyReason"
> {
  const averageWorkerCallCount =
    metric.runCount > 0
      ? roundWorkerTelemetryRatio(metric.workerCallCount / metric.runCount)
      : 0;
  const workerSelectionRate =
    metric.runCount > 0
      ? roundWorkerTelemetryRatio(metric.workerSelectedCount / metric.runCount)
      : 0;
  const workerSkipRate =
    metric.runCount > 0
      ? roundWorkerTelemetryRatio(metric.workerSkippedCount / metric.runCount)
      : 0;

  if (metric.multiWorkerRunCount > 0 || metric.maxWorkerCallCount > 1) {
    const confidence: InvestigationRuntimeWorkerStrategyConfidence =
      metric.multiWorkerRunCount >= 2 ||
      metric.runCount >= HIGH_CONFIDENCE_WORKER_STRATEGY_RUNS
        ? "high"
        : "medium";
    const runLabel = metric.multiWorkerRunCount === 1 ? "run" : "runs";

    return {
      averageWorkerCallCount,
      workerSelectionRate,
      workerSkipRate,
      recommendedStrategy: "explore_multi_step",
      recommendedStrategyConfidence: confidence,
      recommendedStrategyReason: `La escena ya muestra ${metric.multiWorkerRunCount} ${runLabel} con mas de una llamada al worker y un maximo de ${metric.maxWorkerCallCount} llamadas por run.`,
    };
  }

  if (metric.runCount < MIN_WORKER_STRATEGY_RUNS) {
    const runLabel = metric.runCount === 1 ? "run" : "runs";

    return {
      averageWorkerCallCount,
      workerSelectionRate,
      workerSkipRate,
      recommendedStrategy: "gather_more_data",
      recommendedStrategyConfidence: "low",
      recommendedStrategyReason: `Solo hay ${metric.runCount} ${runLabel} medidos para esta escena; falta base para decidir si amerita multi-step.`,
    };
  }

  if (metric.workerSelectedCount === 0) {
    return {
      averageWorkerCallCount,
      workerSelectionRate,
      workerSkipRate,
      recommendedStrategy: "keep_single_step",
      recommendedStrategyConfidence: "high",
      recommendedStrategyReason: `La escena no selecciono worker en ${metric.runCount} runs medidos, asi que no hay senal para agregar mas pasos.`,
    };
  }

  if (metric.workerSkippedCount === 0) {
    return {
      averageWorkerCallCount,
      workerSelectionRate,
      workerSkipRate,
      recommendedStrategy: "keep_single_step",
      recommendedStrategyConfidence:
        metric.runCount >= HIGH_CONFIDENCE_WORKER_STRATEGY_RUNS
          ? "high"
          : "medium",
      recommendedStrategyReason: `La escena siempre resolvio con una sola llamada al worker en ${metric.runCount} runs completos.`,
    };
  }

  return {
    averageWorkerCallCount,
    workerSelectionRate,
    workerSkipRate,
    recommendedStrategy: "keep_single_step",
    recommendedStrategyConfidence:
      metric.runCount >= HIGH_CONFIDENCE_WORKER_STRATEGY_RUNS
        ? "medium"
        : "low",
    recommendedStrategyReason: `La escena alterna entre seleccionar y saltear worker, pero no muestra ningun run multi-step; por ahora conviene mantener una sola llamada.`,
  };
}

function summarizeWorkerTelemetryStrategy(
  checkpointNs: string,
  sceneMetrics: InvestigationRuntimeAuditWorkerSceneMetric[],
): Pick<
  InvestigationRuntimeAuditWorkerTelemetry,
  | "recommendedStrategy"
  | "recommendedStrategyConfidence"
  | "recommendedStrategyReason"
> {
  if (sceneMetrics.length === 0) {
    return {
      recommendedStrategy: "gather_more_data",
      recommendedStrategyConfidence: "low",
      recommendedStrategyReason: `Todavia no hay runs scene-aware medidos dentro de ${checkpointNs || "root"}.`,
    };
  }

  const exploreScenes = sceneMetrics.filter(
    (metric) => metric.recommendedStrategy === "explore_multi_step",
  );

  if (exploreScenes.length > 0) {
    return {
      recommendedStrategy: "explore_multi_step",
      recommendedStrategyConfidence: exploreScenes.some(
        (metric) => metric.recommendedStrategyConfidence === "high",
      )
        ? "high"
        : "medium",
      recommendedStrategyReason: `La evidencia del namespace ${checkpointNs || "root"} ya justifica explorar multi-step en ${formatSceneKindList(exploreScenes.map((metric) => metric.sceneKind))}.`,
    };
  }

  const gatherMoreDataScenes = sceneMetrics.filter(
    (metric) => metric.recommendedStrategy === "gather_more_data",
  );

  if (gatherMoreDataScenes.length > 0) {
    return {
      recommendedStrategy: "gather_more_data",
      recommendedStrategyConfidence: sceneMetrics.some(
        (metric) => metric.recommendedStrategy === "keep_single_step",
      )
        ? "medium"
        : "low",
      recommendedStrategyReason: `Las escenas medidas no muestran multi-step, pero todavia falta mas historial en ${formatSceneKindList(gatherMoreDataScenes.map((metric) => metric.sceneKind))}.`,
    };
  }

  return {
    recommendedStrategy: "keep_single_step",
    recommendedStrategyConfidence: sceneMetrics.every(
      (metric) => metric.recommendedStrategyConfidence === "high",
    )
      ? "high"
      : "medium",
    recommendedStrategyReason: `No aparecen senales de multi-step en ${sceneMetrics.length} escenas medidas dentro de ${checkpointNs || "root"}; conviene mantener una sola llamada por ahora.`,
  };
}

function summarizeRuntimeAuditWorkerTelemetry(
  checkpointNs: string,
  checkpoints: InvestigationRuntimeAuditCheckpoint[],
): InvestigationRuntimeAuditWorkerTelemetry {
  const chronologicalCheckpoints = [...checkpoints].reverse();
  const runs: InvestigationRuntimeAuditWorkerRun[] = [];
  let currentRun: RuntimeAuditWorkerRunAccumulator | null = null;

  for (const checkpoint of chronologicalCheckpoints) {
    const action = checkpoint.channelValues.action;
    const sceneKind = checkpoint.channelValues.sceneFlowKind;

    if (action !== "message" || !isSceneFlowKind(sceneKind)) {
      continue;
    }

    const messageFlowStage =
      typeof checkpoint.channelValues.messageFlowStage === "string"
        ? checkpoint.channelValues.messageFlowStage
        : undefined;
    const runtimeTurn = extractCheckpointRuntimeTurn(checkpoint);

    if (
      messageFlowStage !== "message:completed" ||
      typeof runtimeTurn !== "number"
    ) {
      continue;
    }

    const sceneFlowStage =
      typeof checkpoint.channelValues.sceneFlowStage === "string"
        ? checkpoint.channelValues.sceneFlowStage
        : undefined;
    const workerRoute = checkpoint.channelValues.workerRoute;
    const workerStepCount =
      typeof checkpoint.channelValues.workerStepCount === "number"
        ? checkpoint.channelValues.workerStepCount
        : 0;

    if (
      currentRun &&
      currentRun.sceneKind === sceneKind &&
      currentRun.runtimeTurn === runtimeTurn &&
      currentRun.workerCallCount === workerStepCount &&
      currentRun.workerSelected === (workerRoute === "selected") &&
      currentRun.workerSkipped === (workerRoute === "skipped")
    ) {
      currentRun.endCheckpointId = checkpoint.checkpointId;
      currentRun.checkpointCount += 1;
      if (sceneFlowStage) {
        currentRun.latestSceneFlowStage = sceneFlowStage;
      }
      continue;
    }

    if (currentRun) {
      runs.push({ ...currentRun });
    }

    currentRun = createRuntimeAuditWorkerRun(checkpoint, sceneKind);
    currentRun.endCheckpointId = checkpoint.checkpointId;
    currentRun.checkpointCount = 1;
    currentRun.completed = true;
    currentRun.workerSelected = workerRoute === "selected";
    currentRun.workerSkipped = workerRoute === "skipped";
    currentRun.workerCallCount = workerStepCount;
    currentRun.runtimeTurn = runtimeTurn;

    if (sceneFlowStage) {
      currentRun.latestSceneFlowStage = sceneFlowStage;
    }
  }

  if (currentRun) {
    runs.push({ ...currentRun });
  }

  const sceneMetricsMap = new Map<
    SceneFlowKind,
    RuntimeAuditWorkerSceneMetricAccumulator
  >();

  for (const run of runs) {
    const metric = sceneMetricsMap.get(run.sceneKind) ?? {
      sceneKind: run.sceneKind,
      runCount: 0,
      completedRunCount: 0,
      workerSelectedCount: 0,
      workerSkippedCount: 0,
      workerCallCount: 0,
      multiWorkerRunCount: 0,
      maxWorkerCallCount: 0,
    };

    metric.runCount += 1;
    metric.completedRunCount += run.completed ? 1 : 0;
    metric.workerSelectedCount += run.workerSelected ? 1 : 0;
    metric.workerSkippedCount += run.workerSkipped ? 1 : 0;
    metric.workerCallCount += run.workerCallCount;
    metric.multiWorkerRunCount += run.workerCallCount > 1 ? 1 : 0;
    metric.maxWorkerCallCount = Math.max(
      metric.maxWorkerCallCount,
      run.workerCallCount,
    );
    sceneMetricsMap.set(run.sceneKind, metric);
  }

  const sceneMetrics = Array.from(sceneMetricsMap.values())
    .map((metric) => ({
      ...metric,
      ...summarizeWorkerSceneMetricStrategy(metric),
    }))
    .sort((left, right) => {
      const leftPriority =
        left.recommendedStrategy === "explore_multi_step"
          ? 0
          : left.recommendedStrategy === "gather_more_data"
            ? 1
            : 2;
      const rightPriority =
        right.recommendedStrategy === "explore_multi_step"
          ? 0
          : right.recommendedStrategy === "gather_more_data"
            ? 1
            : 2;

      if (leftPriority !== rightPriority) {
        return leftPriority - rightPriority;
      }

      if (right.multiWorkerRunCount !== left.multiWorkerRunCount) {
        return right.multiWorkerRunCount - left.multiWorkerRunCount;
      }

      if (right.workerCallCount !== left.workerCallCount) {
        return right.workerCallCount - left.workerCallCount;
      }

      return left.sceneKind.localeCompare(right.sceneKind);
    });
  const recentRuns = [...runs].slice(-6).reverse();
  const completedRunCount = runs.filter((run) => run.completed).length;
  const workerSelectedCount = runs.filter((run) => run.workerSelected).length;
  const workerSkippedCount = runs.filter((run) => run.workerSkipped).length;
  const workerCallCount = runs.reduce(
    (total, run) => total + run.workerCallCount,
    0,
  );
  const multiWorkerRunCount = runs.filter(
    (run) => run.workerCallCount > 1,
  ).length;
  const maxWorkerCallCount = runs.reduce(
    (max, run) => Math.max(max, run.workerCallCount),
    0,
  );
  const strategySummary = summarizeWorkerTelemetryStrategy(
    checkpointNs,
    sceneMetrics,
  );

  return {
    checkpointNs,
    runCount: runs.length,
    completedRunCount,
    workerSelectedCount,
    workerSkippedCount,
    workerCallCount,
    multiWorkerRunCount,
    maxWorkerCallCount,
    ...strategySummary,
    sceneMetrics,
    recentRuns,
  };
}

function summarizeCaseWorkerTelemetryStrategy(
  caseTitle: string,
  includedSessionCount: number,
  sceneMetrics: InvestigationRuntimeAuditCaseSceneMetric[],
): Pick<
  InvestigationRuntimeAuditCaseTelemetry,
  | "recommendedStrategy"
  | "recommendedStrategyConfidence"
  | "recommendedStrategyReason"
> {
  if (sceneMetrics.length === 0) {
    return {
      recommendedStrategy: "gather_more_data",
      recommendedStrategyConfidence: "low",
      recommendedStrategyReason: `Todavia no hay runs scene-aware medidos al cruzar las sesiones recientes de ${caseTitle}.`,
    };
  }

  const exploreScenes = sceneMetrics.filter(
    (metric) => metric.recommendedStrategy === "explore_multi_step",
  );

  if (exploreScenes.length > 0) {
    return {
      recommendedStrategy: "explore_multi_step",
      recommendedStrategyConfidence: exploreScenes.some(
        (metric) => metric.recommendedStrategyConfidence === "high",
      )
        ? "high"
        : "medium",
      recommendedStrategyReason: `La evidencia cruzada de ${includedSessionCount} sesiones ya justifica explorar multi-step en ${formatSceneKindList(exploreScenes.map((metric) => metric.sceneKind))}.`,
    };
  }

  const gatherMoreDataScenes = sceneMetrics.filter(
    (metric) => metric.recommendedStrategy === "gather_more_data",
  );

  if (gatherMoreDataScenes.length > 0) {
    return {
      recommendedStrategy: "gather_more_data",
      recommendedStrategyConfidence: sceneMetrics.some(
        (metric) => metric.recommendedStrategy === "keep_single_step",
      )
        ? "medium"
        : "low",
      recommendedStrategyReason: `El historial cruzado de ${caseTitle} todavia necesita mas muestra en ${formatSceneKindList(gatherMoreDataScenes.map((metric) => metric.sceneKind))} antes de probar multi-step.`,
    };
  }

  return {
    recommendedStrategy: "keep_single_step",
    recommendedStrategyConfidence: sceneMetrics.every(
      (metric) => metric.recommendedStrategyConfidence === "high",
    )
      ? "high"
      : "medium",
    recommendedStrategyReason: `No aparecen senales de multi-step al cruzar ${includedSessionCount} sesiones recientes de ${caseTitle}; por ahora conviene mantener una sola llamada.`,
  };
}

function summarizeCaseRuntimeWorkerTelemetry(
  caseId: string,
  caseTitle: string,
  sourceSessionId: string,
  sessionCount: number,
  entries: CaseRuntimeTelemetryEntry[],
): InvestigationRuntimeAuditCaseTelemetry {
  const sceneMetricsMap = new Map<
    SceneFlowKind,
    RuntimeAuditCaseSceneMetricAccumulator
  >();

  for (const entry of entries) {
    for (const metric of entry.telemetry.sceneMetrics) {
      const aggregatedMetric = sceneMetricsMap.get(metric.sceneKind) ?? {
        sceneKind: metric.sceneKind,
        sessionCount: 0,
        runCount: 0,
        completedRunCount: 0,
        workerSelectedCount: 0,
        workerSkippedCount: 0,
        workerCallCount: 0,
        multiWorkerRunCount: 0,
        maxWorkerCallCount: 0,
      };

      aggregatedMetric.sessionCount += 1;
      aggregatedMetric.runCount += metric.runCount;
      aggregatedMetric.completedRunCount += metric.completedRunCount;
      aggregatedMetric.workerSelectedCount += metric.workerSelectedCount;
      aggregatedMetric.workerSkippedCount += metric.workerSkippedCount;
      aggregatedMetric.workerCallCount += metric.workerCallCount;
      aggregatedMetric.multiWorkerRunCount += metric.multiWorkerRunCount;
      aggregatedMetric.maxWorkerCallCount = Math.max(
        aggregatedMetric.maxWorkerCallCount,
        metric.maxWorkerCallCount,
      );
      sceneMetricsMap.set(metric.sceneKind, aggregatedMetric);
    }
  }

  const sceneMetrics = Array.from(sceneMetricsMap.values())
    .map(
      (metric): InvestigationRuntimeAuditCaseSceneMetric => ({
        ...metric,
        ...summarizeWorkerSceneMetricStrategy(metric),
      }),
    )
    .sort((left, right) => {
      const leftPriority =
        left.recommendedStrategy === "explore_multi_step"
          ? 0
          : left.recommendedStrategy === "gather_more_data"
            ? 1
            : 2;
      const rightPriority =
        right.recommendedStrategy === "explore_multi_step"
          ? 0
          : right.recommendedStrategy === "gather_more_data"
            ? 1
            : 2;

      if (leftPriority !== rightPriority) {
        return leftPriority - rightPriority;
      }

      if (right.multiWorkerRunCount !== left.multiWorkerRunCount) {
        return right.multiWorkerRunCount - left.multiWorkerRunCount;
      }

      if (right.workerCallCount !== left.workerCallCount) {
        return right.workerCallCount - left.workerCallCount;
      }

      return left.sceneKind.localeCompare(right.sceneKind);
    });
  const includedSessionCount = entries.length;
  const runCount = entries.reduce(
    (total, entry) => total + entry.telemetry.runCount,
    0,
  );
  const completedRunCount = entries.reduce(
    (total, entry) => total + entry.telemetry.completedRunCount,
    0,
  );
  const workerSelectedCount = entries.reduce(
    (total, entry) => total + entry.telemetry.workerSelectedCount,
    0,
  );
  const workerSkippedCount = entries.reduce(
    (total, entry) => total + entry.telemetry.workerSkippedCount,
    0,
  );
  const workerCallCount = entries.reduce(
    (total, entry) => total + entry.telemetry.workerCallCount,
    0,
  );
  const multiWorkerRunCount = entries.reduce(
    (total, entry) => total + entry.telemetry.multiWorkerRunCount,
    0,
  );
  const maxWorkerCallCount = entries.reduce(
    (max, entry) => Math.max(max, entry.telemetry.maxWorkerCallCount),
    0,
  );
  const strategySummary = summarizeCaseWorkerTelemetryStrategy(
    caseTitle,
    includedSessionCount,
    sceneMetrics,
  );
  const sessions: InvestigationRuntimeAuditCaseSessionTelemetry[] = entries.map(
    (entry) => ({
      sessionId: entry.summary.id,
      status: entry.summary.status,
      updatedAt: entry.summary.updatedAt,
      messageCount: entry.summary.messageCount,
      runCount: entry.telemetry.runCount,
      workerCallCount: entry.telemetry.workerCallCount,
      multiWorkerRunCount: entry.telemetry.multiWorkerRunCount,
      recommendedStrategy: entry.telemetry.recommendedStrategy,
      recommendedStrategyConfidence:
        entry.telemetry.recommendedStrategyConfidence,
      isCurrent: entry.isCurrent,
    }),
  );

  return {
    caseId,
    caseTitle,
    sourceSessionId,
    sessionCount,
    includedSessionCount,
    truncated: sessionCount > includedSessionCount,
    runCount,
    completedRunCount,
    workerSelectedCount,
    workerSkippedCount,
    workerCallCount,
    multiWorkerRunCount,
    maxWorkerCallCount,
    ...strategySummary,
    sceneMetrics,
    sessions,
  };
}

function areComparableValuesEqual(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true;
  }

  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

function pushFieldChange(
  changes: InvestigationRuntimeAuditFieldChange[],
  path: string,
  selectedValue: unknown,
  compareToValue: unknown,
): void {
  if (areComparableValuesEqual(selectedValue, compareToValue)) {
    return;
  }

  changes.push({
    path,
    ...(selectedValue !== undefined ? { selectedValue } : {}),
    ...(compareToValue !== undefined ? { compareToValue } : {}),
  });
}

function buildComparableCollectionKey(value: unknown): string {
  return JSON.stringify(value ?? null);
}

function createCollectionDiff(
  selectedValues: unknown[],
  compareToValues: unknown[],
): { selectedOnly: unknown[]; compareToOnly: unknown[] } {
  const selectedCounts = new Map<string, { count: number; value: unknown }>();
  const compareToCounts = new Map<string, { count: number; value: unknown }>();

  for (const value of selectedValues) {
    const key = buildComparableCollectionKey(value);
    const current = selectedCounts.get(key);

    selectedCounts.set(key, {
      count: (current?.count ?? 0) + 1,
      value,
    });
  }

  for (const value of compareToValues) {
    const key = buildComparableCollectionKey(value);
    const current = compareToCounts.get(key);

    compareToCounts.set(key, {
      count: (current?.count ?? 0) + 1,
      value,
    });
  }

  const selectedOnly: unknown[] = [];
  const compareToOnly: unknown[] = [];
  const keys = new Set([...selectedCounts.keys(), ...compareToCounts.keys()]);

  for (const key of keys) {
    const selectedEntry = selectedCounts.get(key);
    const compareToEntry = compareToCounts.get(key);
    const difference =
      (selectedEntry?.count ?? 0) - (compareToEntry?.count ?? 0);

    if (difference > 0) {
      selectedOnly.push(
        ...Array.from({ length: difference }, () => selectedEntry?.value),
      );
      continue;
    }

    if (difference < 0) {
      compareToOnly.push(
        ...Array.from(
          { length: Math.abs(difference) },
          () => compareToEntry?.value,
        ),
      );
    }
  }

  return {
    selectedOnly: selectedOnly.filter((value) => value !== undefined),
    compareToOnly: compareToOnly.filter((value) => value !== undefined),
  };
}

function pushCollectionChange(
  changes: InvestigationRuntimeAuditCollectionChange[],
  path: string,
  selectedValues: unknown[],
  compareToValues: unknown[],
): void {
  const diff = createCollectionDiff(selectedValues, compareToValues);

  if (diff.selectedOnly.length === 0 && diff.compareToOnly.length === 0) {
    return;
  }

  changes.push({
    path,
    selectedOnly: diff.selectedOnly,
    compareToOnly: diff.compareToOnly,
  });
}

function mapSuggestedActionForComparison(choice: InvestigationSuggestedAction) {
  return {
    id: choice.id,
    kind: choice.kind,
    label: choice.label,
    ...(choice.targetId ? { targetId: choice.targetId } : {}),
  };
}

function mapAccusationReviewOptionForComparison(
  suspect: InvestigationAccusationReviewOption,
) {
  return {
    suspectId: suspect.suspectId,
    label: suspect.label,
  };
}

function getSnapshotTaskMap(snapshot: InvestigationRuntimeAuditSnapshot) {
  return new Map(snapshot.tasks.map((task) => [task.name, task]));
}

function matchesRuntimeAuditCheckpointFilter(
  checkpoint: InvestigationRuntimeAuditCheckpoint,
  options: RuntimeAuditOptions,
): boolean {
  if (options.source && checkpoint.source !== options.source) {
    return false;
  }

  if (typeof options.step === "number" && checkpoint.step !== options.step) {
    return false;
  }

  return true;
}

function buildRuntimeAuditReplay(
  checkpointNs: string,
  checkpointIdsOldestToLatest: string[],
  currentCheckpointId: string,
): InvestigationRuntimeAuditReplay | undefined {
  if (
    !isForkCheckpointNamespace(checkpointNs) ||
    checkpointIdsOldestToLatest.length === 0
  ) {
    return undefined;
  }

  const currentIndex = checkpointIdsOldestToLatest.indexOf(currentCheckpointId);

  if (currentIndex < 0) {
    throw new Error(
      `Runtime checkpoint ${currentCheckpointId} is not part of namespace ${checkpointNs}.`,
    );
  }

  const startCheckpointId = checkpointIdsOldestToLatest[0];
  const latestCheckpointId =
    checkpointIdsOldestToLatest[checkpointIdsOldestToLatest.length - 1];

  if (!startCheckpointId || !latestCheckpointId) {
    throw new Error(
      `Runtime replay metadata is incomplete for namespace ${checkpointNs}.`,
    );
  }

  return {
    checkpointNs,
    checkpointIds: [...checkpointIdsOldestToLatest],
    startCheckpointId,
    latestCheckpointId,
    currentCheckpointId,
    currentIndex,
    totalCheckpoints: checkpointIdsOldestToLatest.length,
    ...(currentIndex > 0
      ? {
          previousCheckpointId: checkpointIdsOldestToLatest[currentIndex - 1],
        }
      : {}),
    ...(currentIndex < checkpointIdsOldestToLatest.length - 1
      ? {
          nextCheckpointId: checkpointIdsOldestToLatest[currentIndex + 1],
        }
      : {}),
  };
}

function resolveRuntimeNamespaceDepth(
  checkpointNs: string,
  namespacesByCheckpointNs: Map<string, InvestigationRuntimeAuditNamespace>,
  activePath = new Set<string>(),
): number {
  if (!checkpointNs) {
    return 0;
  }

  const namespace = namespacesByCheckpointNs.get(checkpointNs);

  if (!namespace) {
    return 1;
  }

  const parentCheckpointNs = namespace.sourceCheckpointNs;

  if (!parentCheckpointNs || activePath.has(checkpointNs)) {
    return 1;
  }

  const nextPath = new Set(activePath);

  nextPath.add(checkpointNs);

  return (
    resolveRuntimeNamespaceDepth(
      parentCheckpointNs,
      namespacesByCheckpointNs,
      nextPath,
    ) + 1
  );
}

function applyBriefingSceneRuntime(
  caseDefinition: CaseDefinition,
  session: InvestigationSession,
  runtime: InvestigationRuntimeState,
  preparedTurn: PreparedMessageTurn | null,
): InvestigationRuntimeState {
  if (
    !preparedTurn ||
    preparedTurn.replyRequest.character.id !== INVESTIGATION_COMPANION_ID
  ) {
    return runtime;
  }

  const nextContacts = sortSuggestedActionsByPriority(runtime.pendingChoices, {
    contact_character: 0,
    review_evidence: 1,
    submit_accusation: 2,
  })
    .filter((choice) => choice.kind === "contact_character" && choice.targetId)
    .map((choice) => getCharacterName(caseDefinition, choice.targetId!))
    .slice(0, 2);
  const anchorEvidence = getUnlockedEvidence(caseDefinition, session)
    .slice(0, 2)
    .map((evidence) => evidence.title);
  const journalAdditions: string[] = [];

  if (nextContacts.length > 0) {
    journalAdditions.push(
      `Vera dejo el briefing apuntado a ${joinReadableList(nextContacts)}.`,
    );
  }

  if (anchorEvidence.length > 0) {
    journalAdditions.push(
      `La hipotesis inicial queda anclada en ${joinReadableList(anchorEvidence)}.`,
    );
  }

  return {
    ...runtime,
    pendingChoices: sortSuggestedActionsByPriority(runtime.pendingChoices, {
      contact_character: 0,
      review_evidence: 1,
      submit_accusation: 2,
    }).slice(0, 2),
    journal: summarizeJournal(runtime.journal, journalAdditions),
    lastSceneSummary:
      nextContacts.length > 0
        ? `Briefing ordenado: ${joinReadableList(nextContacts)} quedan como siguiente frente.`
        : "Briefing ordenado sobre la evidencia inicial.",
  };
}

function applyInterrogationSceneRuntime(
  caseDefinition: CaseDefinition,
  runtime: InvestigationRuntimeState,
  preparedTurn: PreparedMessageTurn | null,
): InvestigationRuntimeState {
  if (
    !preparedTurn ||
    preparedTurn.replyRequest.character.id === INVESTIGATION_COMPANION_ID
  ) {
    return runtime;
  }

  const character = preparedTurn.replyRequest.character;
  const trustByCharacter = { ...runtime.trustByCharacter };
  const suspicionByCharacter = { ...runtime.suspicionByCharacter };
  const focusEvidenceTitles = preparedTurn.replyRequest.unlockedEvidence
    .slice(0, 2)
    .map((evidence) => evidence.title);
  const producedNewMaterial =
    preparedTurn.systemEvents.length > 0 ||
    preparedTurn.unlockedCharacters.length > 0 ||
    preparedTurn.unlockedEvidence.length > 0;
  const isSuspect = caseDefinition.suspectIds.includes(character.id);
  const journalAdditions: string[] = [];

  if (preparedTurn.offTopic) {
    journalAdditions.push(
      `Hubo que reencauzar el interrogatorio con ${character.name}.`,
    );

    return {
      ...runtime,
      pendingChoices: sortSuggestedActionsByPriority(runtime.pendingChoices, {
        review_evidence: 0,
        contact_character: 1,
        submit_accusation: 2,
      }).slice(0, 3),
      journal: summarizeJournal(runtime.journal, journalAdditions),
      lastSceneSummary: `Interrogatorio desviado con ${character.name}; la contradiccion sigue abierta.`,
    };
  }

  if (isSuspect) {
    if (producedNewMaterial) {
      suspicionByCharacter[character.id] = clampMetric(
        (suspicionByCharacter[character.id] ?? 0) + 1,
        0,
        6,
      );
    }

    journalAdditions.push(
      producedNewMaterial
        ? `${character.name} dejo una grieta operativa bajo interrogatorio.`
        : `${character.name} sostuvo su version bajo presion.`,
    );
  } else {
    if (producedNewMaterial) {
      trustByCharacter[character.id] = clampMetric(
        (trustByCharacter[character.id] ?? 0) + 1,
      );
    }

    journalAdditions.push(
      producedNewMaterial
        ? `${character.name} ordeno una linea util para cruzar la escena.`
        : `${character.name} aporto contexto, pero sin cerrar una contradiccion.`,
    );
  }

  if (focusEvidenceTitles.length > 0) {
    journalAdditions.push(
      `La escena queda anclada en ${joinReadableList(focusEvidenceTitles)}.`,
    );
  }

  return {
    ...runtime,
    trustByCharacter,
    suspicionByCharacter,
    pendingChoices: sortSuggestedActionsByPriority(runtime.pendingChoices, {
      review_evidence: 0,
      ...(isSuspect
        ? {
            submit_accusation: 1,
            contact_character: 2,
          }
        : {
            contact_character: 1,
            submit_accusation: 2,
          }),
    }).slice(0, 3),
    journal: summarizeJournal(runtime.journal, journalAdditions),
    lastSceneSummary: isSuspect
      ? producedNewMaterial
        ? `Interrogatorio productivo con ${character.name}; quedo una grieta operativa.`
        : `Interrogatorio sostenido con ${character.name}; la contradiccion sigue abierta.`
      : producedNewMaterial
        ? `Interrogatorio util con ${character.name}; habilito una linea para cruzar.`
        : `Interrogatorio de contexto con ${character.name}.`,
  };
}

function applyFieldworkSceneRuntime(
  caseDefinition: CaseDefinition,
  session: InvestigationSession,
  runtime: InvestigationRuntimeState,
  preparedTurn: PreparedMessageTurn | null,
): InvestigationRuntimeState {
  if (
    !preparedTurn ||
    preparedTurn.replyRequest.character.id !== INVESTIGATION_COMPANION_ID
  ) {
    return runtime;
  }

  const activeLeads = runtime.pendingChoices
    .filter((choice) => choice.kind === "contact_character" && choice.targetId)
    .map((choice) => getCharacterName(caseDefinition, choice.targetId!))
    .slice(0, 2);
  const anchorEvidence = getUnlockedEvidence(caseDefinition, session)
    .slice(-2)
    .map((evidence) => evidence.title);
  const journalAdditions: string[] = [];

  if (activeLeads.length > 0) {
    journalAdditions.push(
      `Vera ordeno el trabajo de campo alrededor de ${joinReadableList(activeLeads)}.`,
    );
  }

  if (anchorEvidence.length > 0) {
    journalAdditions.push(
      `El frente operativo queda anclado en ${joinReadableList(anchorEvidence)}.`,
    );
  }

  return {
    ...runtime,
    journal: summarizeJournal(runtime.journal, journalAdditions),
    lastSceneSummary:
      activeLeads.length > 0
        ? `Fieldwork ordenado: ${joinReadableList(activeLeads)} quedan como frentes activos.`
        : "Fieldwork ordenado sobre la pista disponible.",
  };
}

function applyAccusationSceneRuntime(
  caseDefinition: CaseDefinition,
  session: InvestigationSession,
  runtime: InvestigationRuntimeState,
  preparedTurn: PreparedMessageTurn | null,
  accusationInput: AccusationInput | null,
  accusationResult: AccusationResult | null,
): InvestigationRuntimeState {
  const visibleSuspectNames = getVisibleSuspects(caseDefinition, session)
    .sort(
      (left, right) =>
        (runtime.suspicionByCharacter[right.id] ?? 0) -
        (runtime.suspicionByCharacter[left.id] ?? 0),
    )
    .slice(0, 2)
    .map((suspect) => suspect.name);
  const evidenceTitles = getUnlockedEvidence(caseDefinition, session)
    .slice(-2)
    .map((evidence) => evidence.title);

  if (accusationInput && accusationResult) {
    const suspectName = getCharacterName(
      caseDefinition,
      accusationInput.suspectId,
    );
    const suspicionByCharacter = {
      ...runtime.suspicionByCharacter,
      [accusationInput.suspectId]: Math.max(
        runtime.suspicionByCharacter[accusationInput.suspectId] ?? 0,
        5,
      ),
    };
    const journalAdditions = [
      `La acusacion contra ${suspectName} no cerro el caso y dejo la teoria en disputa.`,
    ];

    if (visibleSuspectNames.length > 0) {
      journalAdditions.push(
        `La presion vuelve sobre ${joinReadableList(visibleSuspectNames)}.`,
      );
    }

    if (evidenceTitles.length > 0) {
      journalAdditions.push(
        `La teoria sigue apoyada en ${joinReadableList(evidenceTitles)}.`,
      );
    }

    return {
      ...runtime,
      suspicionByCharacter,
      pendingChoices: sortSuggestedActionsByPriority(runtime.pendingChoices, {
        review_evidence: 0,
        contact_character: 1,
        submit_accusation: 2,
      }).slice(0, 3),
      journal: summarizeJournal(runtime.journal, journalAdditions),
      lastSceneSummary: `Acusacion en disputa: ${accusationResult.summary}`,
    };
  }

  if (
    !preparedTurn ||
    preparedTurn.replyRequest.character.id !== INVESTIGATION_COMPANION_ID
  ) {
    return {
      ...runtime,
      pendingChoices: sortSuggestedActionsByPriority(runtime.pendingChoices, {
        submit_accusation: 0,
        review_evidence: 1,
        contact_character: 2,
      }).slice(0, 3),
    };
  }

  const accusationReady = runtime.pendingChoices.some(
    (choice) => choice.kind === "submit_accusation",
  );
  const journalAdditions: string[] = [];

  if (visibleSuspectNames.length > 0) {
    journalAdditions.push(
      `Vera tenso la teoria sobre ${joinReadableList(visibleSuspectNames)}.`,
    );
  }

  if (evidenceTitles.length > 0) {
    journalAdditions.push(
      `La acusacion potencial queda sostenida por ${joinReadableList(evidenceTitles)}.`,
    );
  }

  return {
    ...runtime,
    pendingChoices: sortSuggestedActionsByPriority(runtime.pendingChoices, {
      submit_accusation: 0,
      review_evidence: 1,
      contact_character: 2,
    }).slice(0, 3),
    journal: summarizeJournal(runtime.journal, journalAdditions),
    lastSceneSummary: accusationReady
      ? "Acusacion preparada: la teoria ya puede ponerse a prueba."
      : "Acusacion en revision: todavia falta una contradiccion operativa.",
  };
}

function applyAnalysisSceneRuntime(
  caseDefinition: CaseDefinition,
  session: InvestigationSession,
  runtime: InvestigationRuntimeState,
  preparedTurn: PreparedMessageTurn | null,
  accusationInput: AccusationInput | null,
  accusationResult: AccusationResult | null,
): InvestigationRuntimeState {
  if (accusationInput && accusationResult?.verdict === "partial") {
    const accusedName = getCharacterName(
      caseDefinition,
      accusationInput.suspectId,
    );
    const reopenedSuspects = accusationResult.unlockedCharacters.filter(
      (character) => caseDefinition.suspectIds.includes(character.id),
    );
    const reopenedSuspectNames = reopenedSuspects.map(
      (character) => character.name,
    );
    const unlockedEvidenceTitles = accusationResult.unlockedEvidence.map(
      (evidence) => evidence.title,
    );
    const suspicionByCharacter = { ...runtime.suspicionByCharacter };
    const journalAdditions = [
      `La teoria se reabrio: ${accusedName} queda comprometida, pero no alcanza sola.`,
    ];

    suspicionByCharacter[accusationInput.suspectId] = Math.max(
      suspicionByCharacter[accusationInput.suspectId] ?? 0,
      4,
    );

    for (const suspect of reopenedSuspects) {
      suspicionByCharacter[suspect.id] = clampMetric(
        (suspicionByCharacter[suspect.id] ?? 0) + 1,
        0,
        6,
      );
    }

    if (reopenedSuspectNames.length > 0) {
      journalAdditions.push(
        `Nuevo frente de analisis: ${joinReadableList(reopenedSuspectNames)}.`,
      );
    }

    if (unlockedEvidenceTitles.length > 0) {
      journalAdditions.push(
        `Nueva prueba para cruzar: ${joinReadableList(unlockedEvidenceTitles)}.`,
      );
    }

    return {
      ...runtime,
      suspicionByCharacter,
      journal: summarizeJournal(runtime.journal, journalAdditions),
      lastSceneSummary:
        reopenedSuspectNames.length > 0
          ? `Analisis reabierto sobre ${joinReadableList(reopenedSuspectNames)}.`
          : "Analisis reabierto tras una acusacion parcial.",
    };
  }

  if (
    !preparedTurn ||
    preparedTurn.replyRequest.character.id !== INVESTIGATION_COMPANION_ID
  ) {
    return runtime;
  }

  const visibleSuspectNames = getVisibleSuspects(caseDefinition, session)
    .sort(
      (left, right) =>
        (runtime.suspicionByCharacter[right.id] ?? 0) -
        (runtime.suspicionByCharacter[left.id] ?? 0),
    )
    .slice(0, 2)
    .map((suspect) => suspect.name);
  const evidenceTitles = getUnlockedEvidence(caseDefinition, session)
    .slice(-2)
    .map((evidence) => evidence.title);
  const accusationReady = runtime.pendingChoices.some(
    (choice) => choice.kind === "submit_accusation",
  );
  const journalAdditions: string[] = [];

  if (evidenceTitles.length > 0 && visibleSuspectNames.length > 0) {
    journalAdditions.push(
      `Vera cruzo ${joinReadableList(evidenceTitles)} con ${joinReadableList(visibleSuspectNames)} para ordenar la teoria.`,
    );
  } else if (evidenceTitles.length > 0) {
    journalAdditions.push(
      `Vera ordeno la teoria alrededor de ${joinReadableList(evidenceTitles)}.`,
    );
  }

  journalAdditions.push(
    accusationReady
      ? "La teoria ya tiene base operativa para tensar una acusacion."
      : "Todavia falta una contradiccion operativa antes de acusar.",
  );

  return {
    ...runtime,
    journal: summarizeJournal(runtime.journal, journalAdditions),
    lastSceneSummary: accusationReady
      ? "Analisis consolidado: la teoria ya puede ponerse a prueba."
      : "Analisis abierto: falta cerrar una contradiccion operativa.",
  };
}

function applyResolutionSceneRuntime(
  caseDefinition: CaseDefinition,
  runtime: InvestigationRuntimeState,
  accusationInput: AccusationInput | null,
  accusationResult: AccusationResult | null,
): InvestigationRuntimeState {
  if (!accusationInput || !accusationResult) {
    return runtime;
  }

  const suspectName = getCharacterName(
    caseDefinition,
    accusationInput.suspectId,
  );

  return {
    ...runtime,
    suspicionByCharacter: {
      ...runtime.suspicionByCharacter,
      [accusationInput.suspectId]: 6,
    },
    journal: summarizeJournal(runtime.journal, [
      `Caso cerrado sobre ${suspectName}.`,
      `Cierre operativo: ${accusationResult.summary}`,
    ]),
    lastSceneSummary: `Resolucion cerrada: ${accusationResult.summary}`,
  };
}

function applySceneSpecificRuntimeState(
  caseDefinition: CaseDefinition,
  session: InvestigationSession,
  runtime: InvestigationRuntimeState,
  sceneKind: SceneFlowKind,
  preparedTurn: PreparedMessageTurn | null,
  accusationInput: AccusationInput | null,
  accusationResult: AccusationResult | null,
): InvestigationRuntimeState {
  if (sceneKind === "briefing") {
    return applyBriefingSceneRuntime(
      caseDefinition,
      session,
      runtime,
      preparedTurn,
    );
  }

  if (sceneKind === "interrogation") {
    return applyInterrogationSceneRuntime(
      caseDefinition,
      runtime,
      preparedTurn,
    );
  }

  if (sceneKind === "fieldwork") {
    return applyFieldworkSceneRuntime(
      caseDefinition,
      session,
      runtime,
      preparedTurn,
    );
  }

  if (sceneKind === "accusation") {
    return applyAccusationSceneRuntime(
      caseDefinition,
      session,
      runtime,
      preparedTurn,
      accusationInput,
      accusationResult,
    );
  }

  if (sceneKind === "analysis") {
    return applyAnalysisSceneRuntime(
      caseDefinition,
      session,
      runtime,
      preparedTurn,
      accusationInput,
      accusationResult,
    );
  }

  if (sceneKind === "resolution") {
    return applyResolutionSceneRuntime(
      caseDefinition,
      runtime,
      accusationInput,
      accusationResult,
    );
  }

  return runtime;
}

function deriveRuntimeState(
  caseDefinition: CaseDefinition,
  session: InvestigationSession,
  action: GraphAction,
  preparedTurn: PreparedMessageTurn | null,
  sendMessageResult: SendMessageResult | null,
  accusationInput: AccusationInput | null,
  accusationResult: AccusationResult | null,
  sceneKind?: SceneFlowKind,
): InvestigationRuntimeState {
  const previous = ensureRuntimeState(session);
  const interactionCharacterId = preparedTurn?.replyRequest.character.id;
  const runtimeContext = createReplyRuntimeContext(
    caseDefinition,
    session,
    toRuntimeAction(action),
    interactionCharacterId,
  );
  const trustByCharacter = { ...previous.trustByCharacter };
  const suspicionByCharacter = { ...previous.suspicionByCharacter };
  const journalAdditions: string[] = [];
  let lastSceneSummary = previous.lastSceneSummary;
  const pendingInterrupt =
    action === "synchronize"
      ? clonePendingInterrupt(previous.pendingInterrupt)
      : undefined;

  if (preparedTurn && interactionCharacterId) {
    trustByCharacter[interactionCharacterId] = clampMetric(
      (trustByCharacter[interactionCharacterId] ?? 0) +
        (preparedTurn.offTopic ? -1 : 1),
    );

    if (
      caseDefinition.suspectIds.includes(interactionCharacterId) &&
      preparedTurn.systemEvents.length > 0
    ) {
      suspicionByCharacter[interactionCharacterId] = clampMetric(
        (suspicionByCharacter[interactionCharacterId] ?? 0) + 1,
        0,
        6,
      );
    }

    journalAdditions.push(
      `Interrogaste a ${preparedTurn.replyRequest.character.name} sobre ${preparedTurn.replyRequest.playerMessage}.`,
    );
    journalAdditions.push(...preparedTurn.systemEvents);

    if (sendMessageResult?.unlockedCharacters.length) {
      journalAdditions.push(
        `Nuevos contactos: ${sendMessageResult.unlockedCharacters.map((character) => character.name).join(", ")}.`,
      );
    }

    if (sendMessageResult?.unlockedEvidence.length) {
      journalAdditions.push(
        `Nueva evidencia: ${sendMessageResult.unlockedEvidence.map((evidence) => evidence.title).join(", ")}.`,
      );
    }

    lastSceneSummary = preparedTurn.offTopic
      ? `Escena desviada con ${preparedTurn.replyRequest.character.name}; hubo que reencauzar la investigacion.`
      : `Escena con ${preparedTurn.replyRequest.character.name}; la linea activa sigue en ${runtimeContext.currentSceneId}.`;
  }

  if (accusationInput && accusationResult) {
    suspicionByCharacter[accusationInput.suspectId] = clampMetric(
      (suspicionByCharacter[accusationInput.suspectId] ?? 0) + 2,
      0,
      6,
    );
    journalAdditions.push(
      `Acusaste a ${accusationInput.suspectId}: ${accusationResult.summary}`,
    );
    lastSceneSummary = accusationResult.summary;
  }

  const runtime: InvestigationRuntimeState = {
    threadId: session.id,
    phase: runtimeContext.phase,
    turn: runtimeContext.turn,
    currentSceneId: runtimeContext.currentSceneId,
    journal: [],
    pendingChoices: [],
    ...(pendingInterrupt ? { pendingInterrupt } : {}),
    trustByCharacter,
    suspicionByCharacter,
    ...(runtimeContext.activeCharacterId
      ? { activeCharacterId: runtimeContext.activeCharacterId }
      : {}),
    ...(lastSceneSummary ? { lastSceneSummary } : {}),
  };

  runtime.journal = summarizeJournal(previous.journal, journalAdditions);
  runtime.pendingChoices = buildPendingChoices(
    caseDefinition,
    session,
    runtime,
  );
  return applySceneSpecificRuntimeState(
    caseDefinition,
    session,
    runtime,
    sceneKind ?? runtime.phase,
    preparedTurn,
    accusationInput,
    accusationResult,
  );
}

function buildRuntimeUpdateResult(
  caseDefinition: CaseDefinition,
  session: InvestigationSession,
  action: GraphAction,
  preparedTurn: PreparedMessageTurn | null,
  sendMessageResult: SendMessageResult | null,
  accusationInput: AccusationInput | null,
  accusationResult: AccusationResult | null,
  sceneKind?: SceneFlowKind,
) {
  const runtime = deriveRuntimeState(
    caseDefinition,
    session,
    action,
    preparedTurn,
    sendMessageResult,
    accusationInput,
    accusationResult,
    sceneKind,
  );
  const updatedSession = {
    ...session,
    runtime,
  };

  return {
    session: updatedSession,
    ...(sendMessageResult
      ? {
          sendMessageResult: {
            ...sendMessageResult,
            session: updatedSession,
          },
        }
      : {}),
    ...(accusationResult
      ? {
          accusationResult: {
            ...accusationResult,
            session: updatedSession,
          },
        }
      : {}),
  };
}

function resolvePreparedTurnSceneKind(
  preparedTurn: PreparedMessageTurn,
): SceneFlowKind {
  return preparedTurn.replyRequest.runtimeContext.scene.kind;
}

function resolveAccusationOutcomeSceneKind(
  session: InvestigationSession,
): AccusationOutcomeSceneKind {
  if (session.status === "solved") {
    return "resolution";
  }

  if (session.status === "partial") {
    return "analysis";
  }

  return "accusation";
}

function createStandardSceneMessageFlow(
  sceneKind: SceneFlowKind,
  characterReplyClient: CharacterReplyClient,
) {
  return new StateGraph(RuntimeState)
    .addNode(`${sceneKind}_message_request_reply`, async (state) => {
      if (!state.preparedTurn) {
        throw new Error("Prepared turn is required before requesting a reply.");
      }

      const reply = await characterReplyClient.generateReply(
        state.preparedTurn.replyRequest,
      );

      return {
        replyContent: reply.content,
        replyTrace: reply.trace,
        messageFlowStage: "message:reply_generated",
        sceneFlowKind: sceneKind,
        sceneFlowStage: `${sceneKind}:reply_generated`,
        workerRoute: "selected" satisfies WorkerRoute,
        workerStepCount: (state.workerStepCount ?? 0) + 1,
      };
    })
    .addNode(`${sceneKind}_message_apply_turn`, async (state) => {
      if (!state.preparedTurn) {
        throw new Error("Prepared turn is required before applying a message.");
      }

      const result = completeMessageTurn(
        state.preparedTurn,
        state.replyContent || state.preparedTurn.replyRequest.fallbackResponse,
        state.replyTrace ? { replyTrace: state.replyTrace } : {},
      );

      return {
        session: result.session,
        sendMessageResult: {
          ...result,
          ...(state.replyTrace ? { replyTrace: state.replyTrace } : {}),
        },
        messageFlowStage: "message:applied",
        sceneFlowKind: sceneKind,
        sceneFlowStage: `${sceneKind}:message_applied`,
      };
    })
    .addNode(`${sceneKind}_message_finalize_runtime`, async (state) => {
      return {
        ...buildRuntimeUpdateResult(
          state.caseDefinition,
          state.session,
          state.action,
          state.preparedTurn,
          state.sendMessageResult,
          state.accusationInput,
          state.accusationResult,
          sceneKind,
        ),
        messageFlowStage: "message:completed",
        sceneFlowKind: sceneKind,
        sceneFlowStage: `${sceneKind}:message_completed`,
      };
    })
    .addConditionalEdges(START, (state) =>
      state.preparedTurn?.offTopic
        ? `${sceneKind}_message_apply_turn`
        : `${sceneKind}_message_request_reply`,
    )
    .addEdge(
      `${sceneKind}_message_request_reply`,
      `${sceneKind}_message_apply_turn`,
    )
    .addEdge(
      `${sceneKind}_message_apply_turn`,
      `${sceneKind}_message_finalize_runtime`,
    )
    .addEdge(`${sceneKind}_message_finalize_runtime`, END)
    .compile({
      name: `${sceneKind}_message_scene_flow`,
    });
}

function createSemanticSceneMessageFlow(
  sceneKind: SemanticSceneFlowKind,
  characterReplyClient: CharacterReplyClient,
  buildSemantics: (
    caseDefinition: CaseDefinition,
    session: InvestigationSession,
    preparedTurn: PreparedMessageTurn,
  ) => RuntimeSceneSemantics,
) {
  return new StateGraph(RuntimeState)
    .addNode(`${sceneKind}_message_prepare_semantics`, async (state) => {
      if (!state.preparedTurn) {
        throw new Error(
          "Prepared turn is required before preparing scene semantics.",
        );
      }

      const semantics = buildSemantics(
        state.caseDefinition,
        state.session,
        state.preparedTurn,
      );

      return {
        messageFlowStage: "message:scene_semantics_prepared",
        sceneFlowKind: sceneKind,
        sceneSemantics: semantics,
        sceneFlowStage: `${sceneKind}:semantics_prepared`,
      };
    })
    .addNode(`${sceneKind}_message_scope_context`, async (state) => {
      if (!state.preparedTurn || !state.sceneSemantics) {
        throw new Error(
          "Prepared turn and scene semantics are required before scoping context.",
        );
      }

      return {
        preparedTurn: scopePreparedTurnForScene(
          state.caseDefinition,
          state.preparedTurn,
          state.sceneSemantics,
        ),
        messageFlowStage: "message:context_scoped",
        sceneFlowKind: sceneKind,
        sceneFlowStage: `${sceneKind}:context_scoped`,
      };
    })
    .addNode(`${sceneKind}_message_scope_policy`, async (state) => {
      if (!state.preparedTurn || !state.sceneSemantics) {
        throw new Error(
          "Prepared turn and scene semantics are required before scoping policy.",
        );
      }

      return {
        preparedTurn: scopePreparedTurnPolicyForScene(
          sceneKind,
          state.caseDefinition,
          state.preparedTurn,
          state.sceneSemantics,
        ),
        messageFlowStage: "message:policy_scoped",
        sceneFlowKind: sceneKind,
        sceneFlowStage: `${sceneKind}:policy_scoped`,
      };
    })
    .addNode(`${sceneKind}_message_route_reply`, async (state) => {
      if (!state.preparedTurn) {
        throw new Error(
          "Prepared turn is required before routing the reply path.",
        );
      }

      return {
        messageFlowStage: "message:reply_path_determined",
        sceneFlowKind: sceneKind,
        sceneFlowStage: state.preparedTurn.offTopic
          ? `${sceneKind}:worker_skipped`
          : `${sceneKind}:worker_selected`,
        workerRoute: state.preparedTurn.offTopic
          ? ("skipped" satisfies WorkerRoute)
          : ("selected" satisfies WorkerRoute),
        workerStepCount: 0,
      };
    })
    .addNode(`${sceneKind}_message_request_reply`, async (state) => {
      if (!state.preparedTurn) {
        throw new Error("Prepared turn is required before requesting a reply.");
      }

      const reply = await characterReplyClient.generateReply(
        state.preparedTurn.replyRequest,
      );

      return {
        replyContent: reply.content,
        replyTrace: reply.trace,
        messageFlowStage: "message:reply_generated",
        sceneFlowKind: sceneKind,
        sceneFlowStage: `${sceneKind}:reply_generated`,
        workerRoute: "selected" satisfies WorkerRoute,
        workerStepCount: (state.workerStepCount ?? 0) + 1,
      };
    })
    .addNode(`${sceneKind}_message_apply_turn`, async (state) => {
      if (!state.preparedTurn) {
        throw new Error("Prepared turn is required before applying a message.");
      }

      const result = completeMessageTurn(
        state.preparedTurn,
        state.replyContent || state.preparedTurn.replyRequest.fallbackResponse,
        state.replyTrace ? { replyTrace: state.replyTrace } : {},
      );

      return {
        session: result.session,
        sendMessageResult: {
          ...result,
          ...(state.replyTrace ? { replyTrace: state.replyTrace } : {}),
        },
        messageFlowStage: "message:applied",
        sceneFlowKind: sceneKind,
        sceneFlowStage: `${sceneKind}:message_applied`,
      };
    })
    .addNode(`${sceneKind}_message_finalize_runtime`, async (state) => {
      return {
        ...buildRuntimeUpdateResult(
          state.caseDefinition,
          state.session,
          state.action,
          state.preparedTurn,
          state.sendMessageResult,
          state.accusationInput,
          state.accusationResult,
          sceneKind,
        ),
        messageFlowStage: "message:completed",
        sceneFlowKind: sceneKind,
        sceneFlowStage: `${sceneKind}:message_completed`,
      };
    })
    .addEdge(START, `${sceneKind}_message_prepare_semantics`)
    .addEdge(
      `${sceneKind}_message_prepare_semantics`,
      `${sceneKind}_message_scope_context`,
    )
    .addEdge(
      `${sceneKind}_message_scope_context`,
      `${sceneKind}_message_scope_policy`,
    )
    .addEdge(
      `${sceneKind}_message_scope_policy`,
      `${sceneKind}_message_route_reply`,
    )
    .addConditionalEdges(`${sceneKind}_message_route_reply`, (state) =>
      state.preparedTurn?.offTopic
        ? `${sceneKind}_message_apply_turn`
        : `${sceneKind}_message_request_reply`,
    )
    .addEdge(
      `${sceneKind}_message_request_reply`,
      `${sceneKind}_message_apply_turn`,
    )
    .addEdge(
      `${sceneKind}_message_apply_turn`,
      `${sceneKind}_message_finalize_runtime`,
    )
    .addEdge(`${sceneKind}_message_finalize_runtime`, END)
    .compile({
      name: `${sceneKind}_message_scene_flow`,
    });
}

function createAccusationSceneFinalizeFlow(
  sceneKind: AccusationOutcomeSceneKind,
) {
  return new StateGraph(RuntimeState)
    .addNode(`${sceneKind}_accusation_finalize_runtime`, async (state) => {
      return {
        ...buildRuntimeUpdateResult(
          state.caseDefinition,
          state.session,
          state.action,
          state.preparedTurn,
          state.sendMessageResult,
          state.accusationInput,
          state.accusationResult,
          sceneKind,
        ),
        accusationFlowStage: "accusation:completed",
        sceneFlowKind: sceneKind,
        sceneFlowStage: `${sceneKind}:accusation_completed`,
      };
    })
    .addEdge(START, `${sceneKind}_accusation_finalize_runtime`)
    .addEdge(`${sceneKind}_accusation_finalize_runtime`, END)
    .compile({
      name: `${sceneKind}_accusation_scene_flow`,
    });
}

function createSemanticAccusationSceneFinalizeFlow(
  sceneKind: SemanticAccusationOutcomeSceneKind,
  buildSemantics: (
    caseDefinition: CaseDefinition,
    session: InvestigationSession,
    accusationInput: AccusationInput,
    accusationResult: AccusationResult,
  ) => RuntimeSceneSemantics,
) {
  return new StateGraph(RuntimeState)
    .addNode(`${sceneKind}_accusation_prepare_semantics`, async (state) => {
      if (!state.accusationInput || !state.accusationResult) {
        throw new Error(
          "Accusation result is required before preparing outcome semantics.",
        );
      }

      return {
        accusationFlowStage: "accusation:scene_semantics_prepared",
        sceneFlowKind: sceneKind,
        sceneSemantics: buildSemantics(
          state.caseDefinition,
          state.session,
          state.accusationInput,
          state.accusationResult,
        ),
        sceneFlowStage: `${sceneKind}:accusation_semantics_prepared`,
      };
    })
    .addNode(`${sceneKind}_accusation_finalize_runtime`, async (state) => {
      return {
        ...buildRuntimeUpdateResult(
          state.caseDefinition,
          state.session,
          state.action,
          state.preparedTurn,
          state.sendMessageResult,
          state.accusationInput,
          state.accusationResult,
          sceneKind,
        ),
        accusationFlowStage: "accusation:completed",
        sceneFlowKind: sceneKind,
        sceneFlowStage: `${sceneKind}:accusation_completed`,
      };
    })
    .addEdge(START, `${sceneKind}_accusation_prepare_semantics`)
    .addEdge(
      `${sceneKind}_accusation_prepare_semantics`,
      `${sceneKind}_accusation_finalize_runtime`,
    )
    .addEdge(`${sceneKind}_accusation_finalize_runtime`, END)
    .compile({
      name: `${sceneKind}_accusation_scene_flow`,
    });
}

function createSynchronizeFlow() {
  return new StateGraph(RuntimeState)
    .addNode("synchronize_update_runtime", async (state) => {
      return buildRuntimeUpdateResult(
        state.caseDefinition,
        state.session,
        state.action,
        state.preparedTurn,
        state.sendMessageResult,
        state.accusationInput,
        state.accusationResult,
      );
    })
    .addEdge(START, "synchronize_update_runtime")
    .addEdge("synchronize_update_runtime", END)
    .compile({
      name: "synchronize_flow",
    });
}

function createMessageFlow(characterReplyClient: CharacterReplyClient) {
  const briefingMessageSceneFlow = createSemanticSceneMessageFlow(
    "briefing",
    characterReplyClient,
    buildBriefingSceneSemantics,
  );
  const fieldworkMessageSceneFlow = createSemanticSceneMessageFlow(
    "fieldwork",
    characterReplyClient,
    buildFieldworkSceneSemantics,
  );
  const interrogationMessageSceneFlow = createSemanticSceneMessageFlow(
    "interrogation",
    characterReplyClient,
    buildInterrogationSceneSemantics,
  );
  const analysisMessageSceneFlow = createSemanticSceneMessageFlow(
    "analysis",
    characterReplyClient,
    buildAnalysisSceneSemantics,
  );
  const accusationMessageSceneFlow = createSemanticSceneMessageFlow(
    "accusation",
    characterReplyClient,
    buildAccusationMessageSceneSemantics,
  );
  const resolutionMessageSceneFlow = createStandardSceneMessageFlow(
    "resolution",
    characterReplyClient,
  );

  return new StateGraph(RuntimeState)
    .addNode("message_prepare_turn", async (state) => {
      if (!state.messageCommand) {
        throw new Error("Missing message command for runtime graph.");
      }

      const preparedTurn = prepareSynchronizedMessageTurn(
        state.caseDefinition,
        state.session,
        state.messageCommand,
      );

      if (preparedTurn.offTopic) {
        return {
          preparedTurn,
          replyContent: preparedTurn.replyRequest.fallbackResponse,
          replyTrace: {
            origin: "api",
            provider: "none",
            status: "fallback",
            reason: "off_topic_redirect",
            latencyMs: 0,
          } satisfies CharacterReplyTrace,
          messageFlowStage: "message:prepared",
          workerRoute: "skipped" satisfies WorkerRoute,
          workerStepCount: 0,
        };
      }

      return {
        preparedTurn,
        messageFlowStage: "message:prepared",
        workerRoute: null,
        workerStepCount: 0,
      };
    })
    .addNode("message_resolve_scene", async (state) => {
      if (!state.preparedTurn) {
        throw new Error(
          "Prepared turn is required before resolving the message scene.",
        );
      }

      const sceneKind = resolvePreparedTurnSceneKind(state.preparedTurn);

      return {
        messageFlowStage: "message:scene_routed",
        sceneFlowKind: sceneKind,
        sceneFlowStage: `${sceneKind}:message_routed`,
      };
    })
    .addNode(
      "route_message_scene",
      async (state) => {
        if (state.sceneFlowKind === "briefing") {
          return new Command({
            goto: "run_briefing_message_scene",
          });
        }

        if (state.sceneFlowKind === "fieldwork") {
          return new Command({
            goto: "run_fieldwork_message_scene",
          });
        }

        if (state.sceneFlowKind === "analysis") {
          return new Command({
            goto: "run_analysis_message_scene",
          });
        }

        if (state.sceneFlowKind === "accusation") {
          return new Command({
            goto: "run_accusation_message_scene",
          });
        }

        if (state.sceneFlowKind === "resolution") {
          return new Command({
            goto: "run_resolution_message_scene",
          });
        }

        return new Command({
          goto: "run_interrogation_message_scene",
        });
      },
      {
        ends: [
          "run_briefing_message_scene",
          "run_fieldwork_message_scene",
          "run_interrogation_message_scene",
          "run_analysis_message_scene",
          "run_accusation_message_scene",
          "run_resolution_message_scene",
        ],
      },
    )
    .addNode("run_briefing_message_scene", briefingMessageSceneFlow)
    .addNode("run_fieldwork_message_scene", fieldworkMessageSceneFlow)
    .addNode("run_interrogation_message_scene", interrogationMessageSceneFlow)
    .addNode("run_analysis_message_scene", analysisMessageSceneFlow)
    .addNode("run_accusation_message_scene", accusationMessageSceneFlow)
    .addNode("run_resolution_message_scene", resolutionMessageSceneFlow)
    .addEdge(START, "message_prepare_turn")
    .addEdge("message_prepare_turn", "message_resolve_scene")
    .addEdge("message_resolve_scene", "route_message_scene")
    .compile({
      name: "message_flow",
    });
}

function createAccusationFlow() {
  const analysisAccusationSceneFlow = createSemanticAccusationSceneFinalizeFlow(
    "analysis",
    buildAnalysisAccusationSceneSemantics,
  );
  const accusationAccusationSceneFlow =
    createAccusationSceneFinalizeFlow("accusation");
  const resolutionAccusationSceneFlow =
    createSemanticAccusationSceneFinalizeFlow(
      "resolution",
      buildResolutionAccusationSceneSemantics,
    );

  return new StateGraph(RuntimeState)
    .addNode("accusation_prepare_submission", async (state) => {
      if (!state.accusationInput) {
        throw new Error("Missing accusation input for runtime graph.");
      }

      const visibleSuspects = getVisibleSuspects(
        state.caseDefinition,
        state.session,
      );
      const focusEvidenceIds = getUnlockedEvidence(
        state.caseDefinition,
        state.session,
      )
        .slice(-2)
        .map((evidence) => evidence.id);

      return {
        accusationFlowStage: "accusation:prepared",
        sceneFlowKind: "accusation" satisfies SceneFlowKind,
        sceneSemantics: {
          kind: "accusation",
          mode: "submission_commitment",
          focusCharacterIds: visibleSuspects
            .slice(0, 3)
            .map((suspect) => suspect.id),
          focusEvidenceIds,
          promptNotes: [
            `Acusacion preparada contra ${getCharacterName(
              state.caseDefinition,
              state.accusationInput.suspectId,
            )}.`,
          ],
        } satisfies RuntimeSceneSemantics,
        sceneFlowStage: "accusation:submission_prepared",
      };
    })
    .addNode("accusation_apply_submission", async (state) => {
      if (!state.accusationInput) {
        throw new Error("Missing accusation input for runtime graph.");
      }

      const result = submitAccusationForCase(
        state.caseDefinition,
        state.session,
        state.accusationInput.suspectId,
        state.accusationInput.rationale,
      );

      return {
        session: result.session,
        accusationResult: result,
        accusationFlowStage: "accusation:applied",
      };
    })
    .addNode("accusation_resolve_scene", async (state) => {
      const sceneKind = resolveAccusationOutcomeSceneKind(state.session);

      return {
        sceneFlowKind: sceneKind,
        sceneFlowStage: `${sceneKind}:accusation_routed`,
      };
    })
    .addNode(
      "route_accusation_scene",
      async (state) => {
        if (state.sceneFlowKind === "analysis") {
          return new Command({
            goto: "run_analysis_accusation_scene",
          });
        }

        if (state.sceneFlowKind === "resolution") {
          return new Command({
            goto: "run_resolution_accusation_scene",
          });
        }

        return new Command({
          goto: "run_accusation_accusation_scene",
        });
      },
      {
        ends: [
          "run_analysis_accusation_scene",
          "run_accusation_accusation_scene",
          "run_resolution_accusation_scene",
        ],
      },
    )
    .addNode("run_analysis_accusation_scene", analysisAccusationSceneFlow)
    .addNode("run_accusation_accusation_scene", accusationAccusationSceneFlow)
    .addNode("run_resolution_accusation_scene", resolutionAccusationSceneFlow)
    .addEdge(START, "accusation_prepare_submission")
    .addEdge("accusation_prepare_submission", "accusation_apply_submission")
    .addEdge("accusation_apply_submission", "accusation_resolve_scene")
    .addEdge("accusation_resolve_scene", "route_accusation_scene")
    .compile({
      name: "accusation_flow",
    });
}

function createRuntimeGraph(
  characterReplyClient: CharacterReplyClient,
  checkpointer: BaseCheckpointSaver,
) {
  const synchronizeFlow = createSynchronizeFlow();
  const messageFlow = createMessageFlow(characterReplyClient);
  const accusationFlow = createAccusationFlow();
  const contactCharacterInterruptFlow = createPlayerChoiceResolutionSubgraph(
    "contact_character",
    "contact_character_prepare_runtime",
    "contact_character_complete_flow",
    applyContactCharacterChoiceInterrupt,
    "contact_character:completed",
  );
  const reviewEvidenceInterruptFlow = createPlayerChoiceResolutionSubgraph(
    "review_evidence",
    "review_evidence_prepare_runtime",
    "review_evidence_complete_flow",
    applyReviewEvidenceChoiceInterrupt,
    "review_evidence:completed",
  );
  const submitAccusationInterruptFlow = createPlayerChoiceResolutionSubgraph(
    "submit_accusation",
    "submit_accusation_prepare_runtime",
    "submit_accusation_complete_flow",
    applySubmitAccusationChoiceInterrupt,
    "submit_accusation:completed",
  );

  return new StateGraph(RuntimeState)
    .addNode("sync_runtime", async (state) => {
      return {
        session: {
          ...state.session,
          runtime: ensureRuntimeState(state.session),
        },
      };
    })
    .addNode(
      "route_action",
      async (state) => {
        if (state.action === "message") {
          return new Command({
            goto: "run_message_flow",
          });
        }

        if (state.action === "accusation") {
          return new Command({
            goto: "run_accusation_flow",
          });
        }

        if (state.action === "interrupt_player_choice") {
          return new Command({
            goto: "stage_player_choice_interrupt",
          });
        }

        if (state.action === "interrupt_accusation_review") {
          return new Command({
            goto: "stage_accusation_review_interrupt",
          });
        }

        return new Command({
          goto: "run_synchronize_flow",
        });
      },
      {
        ends: [
          "run_message_flow",
          "run_accusation_flow",
          "stage_player_choice_interrupt",
          "stage_accusation_review_interrupt",
          "run_synchronize_flow",
        ],
      },
    )
    .addNode("run_synchronize_flow", synchronizeFlow)
    .addNode("run_message_flow", messageFlow)
    .addNode("run_accusation_flow", accusationFlow)
    .addNode("stage_player_choice_interrupt", async (state) => {
      const runtime = ensureRuntimeState(state.session);

      if (runtime.pendingInterrupt?.kind === "player_choice") {
        return {
          session: {
            ...state.session,
            runtime,
          },
          playerChoiceRoute: null,
          playerChoiceStage: "player_choice_interrupt:staged",
        };
      }

      if (runtime.pendingInterrupt) {
        throw new Error(
          `Runtime already has a pending ${runtime.pendingInterrupt.kind} interrupt.`,
        );
      }

      if (runtime.pendingChoices.length === 0) {
        throw new Error("No pending choices available for interruption.");
      }

      return {
        session: {
          ...state.session,
          runtime: {
            ...runtime,
            pendingInterrupt: buildPlayerChoiceInterrupt(runtime),
          },
        },
        playerChoiceRoute: null,
        playerChoiceStage: "player_choice_interrupt:staged",
      };
    })
    .addNode("pause_for_player_choice", async (state) => {
      const runtime = ensureRuntimeState(state.session);

      if (runtime.pendingInterrupt?.kind !== "player_choice") {
        throw new Error(
          "Player choice interrupt is not staged for this thread.",
        );
      }

      return {
        playerChoiceResume: interrupt<
          {
            kind: "player_choice";
            phase: InvestigationRuntimeState["phase"];
            currentSceneId: string;
            choices: InvestigationSuggestedAction[];
          },
          PlayerChoiceResume
        >({
          kind: "player_choice",
          phase: runtime.phase,
          currentSceneId: runtime.currentSceneId,
          choices: cloneSuggestedActions(runtime.pendingInterrupt.choices),
        }),
        playerChoiceRoute: null,
        playerChoiceStage: "player_choice_interrupt:paused",
      };
    })
    .addNode("select_player_choice_interrupt", async (state) => {
      const runtime = ensureRuntimeState(state.session);

      if (runtime.pendingInterrupt?.kind !== "player_choice") {
        throw new Error(
          "Player choice interrupt is not staged for this thread.",
        );
      }

      const choiceId = state.playerChoiceResume?.choiceId;
      const selectedChoice = runtime.pendingInterrupt.choices.find(
        (choice) => choice.id === choiceId,
      );

      if (!choiceId || !selectedChoice) {
        throw new Error(
          "Choice resume payload does not match any pending runtime choice.",
        );
      }

      return {
        playerChoiceResult: {
          ...selectedChoice,
        },
        session: {
          ...state.session,
          runtime: {
            ...runtime,
            pendingInterrupt: undefined,
          },
        },
        playerChoiceRoute: selectedChoice.kind,
        playerChoiceStage: "player_choice_interrupt:selected",
      };
    })
    .addNode(
      "route_player_choice_interrupt",
      async (state) => {
        const selectedChoice = ensureSelectedPlayerChoice(
          state.playerChoiceResult,
        );

        if (selectedChoice.kind === "contact_character") {
          return new Command({
            goto: "resolve_contact_character_interrupt",
          });
        }

        if (selectedChoice.kind === "review_evidence") {
          return new Command({
            goto: "resolve_review_evidence_interrupt",
          });
        }

        return new Command({
          goto: "resolve_submit_accusation_interrupt",
        });
      },
      {
        ends: [
          "resolve_contact_character_interrupt",
          "resolve_review_evidence_interrupt",
          "resolve_submit_accusation_interrupt",
        ],
      },
    )
    .addNode(
      "resolve_contact_character_interrupt",
      contactCharacterInterruptFlow,
    )
    .addNode("resolve_review_evidence_interrupt", reviewEvidenceInterruptFlow)
    .addNode(
      "resolve_submit_accusation_interrupt",
      submitAccusationInterruptFlow,
    )
    .addNode("stage_accusation_review_interrupt", async (state) => {
      const runtime = ensureRuntimeState(state.session);

      if (runtime.pendingInterrupt?.kind === "accusation_review") {
        return {
          session: {
            ...state.session,
            runtime,
          },
          accusationReviewResult: null,
          accusationReviewStage: "accusation_review:staged",
        };
      }

      if (runtime.pendingInterrupt) {
        throw new Error(
          `Runtime already has a pending ${runtime.pendingInterrupt.kind} interrupt.`,
        );
      }

      const suspects = buildAccusationReviewOptions(
        state.caseDefinition,
        state.session,
      );

      if (suspects.length === 0) {
        throw new Error("No visible suspects available for accusation review.");
      }

      return {
        session: {
          ...state.session,
          runtime: {
            ...runtime,
            pendingInterrupt: buildAccusationReviewInterrupt(
              state.caseDefinition,
              state.session,
            ),
          },
        },
        accusationReviewResult: null,
        accusationReviewStage: "accusation_review:staged",
      };
    })
    .addNode("pause_for_accusation_review", async (state) => {
      const runtime = ensureRuntimeState(state.session);

      if (runtime.pendingInterrupt?.kind !== "accusation_review") {
        throw new Error(
          "Accusation review interrupt is not staged for this thread.",
        );
      }

      return {
        accusationReviewResume: interrupt<
          {
            kind: "accusation_review";
            phase: InvestigationRuntimeState["phase"];
            currentSceneId: string;
            suspects: InvestigationAccusationReviewOption[];
          },
          AccusationReviewResume
        >({
          kind: "accusation_review",
          phase: runtime.phase,
          currentSceneId: runtime.currentSceneId,
          suspects: cloneAccusationReviewOptions(
            runtime.pendingInterrupt.suspects,
          ),
        }),
        accusationReviewStage: "accusation_review:paused",
      };
    })
    .addNode("select_accusation_review_interrupt", async (state) => {
      const runtime = ensureRuntimeState(state.session);

      if (runtime.pendingInterrupt?.kind !== "accusation_review") {
        throw new Error(
          "Accusation review interrupt is not staged for this thread.",
        );
      }

      const suspectId = state.accusationReviewResume?.suspectId;
      const rationale = state.accusationReviewResume?.rationale.trim();
      const selectedSuspect = runtime.pendingInterrupt.suspects.find(
        (suspect) => suspect.suspectId === suspectId,
      );

      if (!suspectId || !rationale || !selectedSuspect) {
        throw new Error(
          "Accusation review resume payload does not match a visible suspect.",
        );
      }

      return {
        session: {
          ...state.session,
          runtime: {
            ...runtime,
            pendingInterrupt: undefined,
          },
        },
        accusationReviewResume: {
          suspectId,
          rationale,
        },
        accusationReviewResult: {
          ...selectedSuspect,
        },
        accusationReviewStage: "accusation_review:selected",
      };
    })
    .addNode("resolve_accusation_review_interrupt", async (state) => {
      const selectedSuspect = ensureSelectedAccusationReviewOption(
        state.accusationReviewResult,
      );
      const rationale = state.accusationReviewResume?.rationale.trim();

      if (!rationale) {
        throw new Error(
          "Accusation review resume payload requires a rationale.",
        );
      }

      return {
        action: "accusation" satisfies GraphAction,
        accusationInput: {
          suspectId: selectedSuspect.suspectId,
          rationale,
        },
        accusationReviewResume: {
          suspectId: selectedSuspect.suspectId,
          rationale,
        },
        accusationReviewStage: "accusation_review:completed",
      };
    })
    .addEdge(START, "sync_runtime")
    .addEdge("sync_runtime", "route_action")
    .addEdge("run_synchronize_flow", END)
    .addEdge("run_message_flow", END)
    .addEdge("run_accusation_flow", END)
    .addEdge("stage_player_choice_interrupt", "pause_for_player_choice")
    .addEdge("pause_for_player_choice", "select_player_choice_interrupt")
    .addEdge("select_player_choice_interrupt", "route_player_choice_interrupt")
    .addEdge("resolve_contact_character_interrupt", END)
    .addEdge("resolve_review_evidence_interrupt", END)
    .addEdge("resolve_submit_accusation_interrupt", END)
    .addEdge("stage_accusation_review_interrupt", "pause_for_accusation_review")
    .addEdge(
      "pause_for_accusation_review",
      "select_accusation_review_interrupt",
    )
    .addEdge(
      "select_accusation_review_interrupt",
      "resolve_accusation_review_interrupt",
    )
    .addEdge("resolve_accusation_review_interrupt", "run_accusation_flow")
    .compile({
      checkpointer,
    });
}

@Injectable()
export class InvestigationRuntimeGraphService {
  private readonly graph: ReturnType<typeof createRuntimeGraph>;
  private readonly checkpointer: InvestigationRuntimeSaver;

  constructor(
    private readonly characterReplyClient: CharacterReplyClient,
    private readonly databaseService: DatabaseService,
  ) {
    this.checkpointer = createInvestigationRuntimeSaver(databaseService);
    this.graph = createRuntimeGraph(characterReplyClient, this.checkpointer);
  }

  async synchronize(
    caseDefinition: CaseDefinition,
    session: InvestigationSession,
  ): Promise<InvestigationSession> {
    const result = await this.graph.invoke(
      {
        caseDefinition,
        session,
        action: "synchronize",
        messageCommand: null,
        accusationInput: null,
        preparedTurn: null,
        replyContent: "",
        replyTrace: null,
        sendMessageResult: null,
        accusationResult: null,
        messageFlowStage: null,
        accusationFlowStage: null,
        sceneFlowKind: null,
        sceneSemantics: null,
        sceneFlowStage: null,
        workerRoute: null,
        workerStepCount: null,
        playerChoiceResume: null,
        playerChoiceResult: null,
        playerChoiceRoute: null,
        playerChoiceStage: null,
        accusationReviewResume: null,
        accusationReviewResult: null,
        accusationReviewStage: null,
      },
      {
        configurable: {
          thread_id: session.id,
        },
      },
    );

    return result.session;
  }

  async getRuntimeAudit(
    session: InvestigationSession,
    options: RuntimeAuditOptions = {},
  ): Promise<InvestigationRuntimeAudit> {
    const checkpointNs = getCheckpointNamespaceValue(options.checkpointNs);
    const compareToCheckpointNs =
      options.compareToCheckpointNs !== undefined
        ? getCheckpointNamespaceValue(options.compareToCheckpointNs)
        : undefined;
    const limit = Math.max(1, Math.min(options.limit ?? 50, 200));
    const checkpoints: InvestigationRuntimeAuditCheckpoint[] = [];
    let checkpointCount = 0;

    for await (const tuple of this.checkpointer.list(
      this.buildCheckpointConfig(session.id, checkpointNs),
      {
        ...(options.beforeCheckpointId
          ? {
              before: this.buildCheckpointConfig(
                session.id,
                checkpointNs,
                options.beforeCheckpointId,
              ),
            }
          : {}),
      },
    )) {
      const checkpoint = this.mapCheckpointTupleToAudit(tuple);

      if (!matchesRuntimeAuditCheckpointFilter(checkpoint, options)) {
        continue;
      }

      checkpointCount += 1;

      if (checkpoints.length < limit) {
        checkpoints.push(checkpoint);
      }
    }

    if (checkpoints.length === 0) {
      const latestTuple = await this.checkpointer.getTuple(
        this.buildCheckpointConfig(session.id, checkpointNs),
      );

      if (!latestTuple) {
        throw new Error(
          `Runtime checkpoint namespace ${checkpointNs || "<root>"} was not found for thread ${session.id}.`,
        );
      }
    }

    if (options.checkpointId) {
      const selectedTuple = await this.checkpointer.getTuple(
        this.buildCheckpointConfig(
          session.id,
          checkpointNs,
          options.checkpointId,
        ),
      );

      if (!selectedTuple) {
        throw new Error(
          `Runtime checkpoint ${options.checkpointId} was not found in namespace ${checkpointNs || "<root>"}.`,
        );
      }
    }

    if (
      (options.compareToCheckpointId || compareToCheckpointNs !== undefined) &&
      !options.checkpointId
    ) {
      throw new Error(
        "Runtime checkpoint comparison requires checkpointId for the selected snapshot.",
      );
    }

    if (options.compareToCheckpointId || compareToCheckpointNs !== undefined) {
      const comparisonTuple = await this.checkpointer.getTuple(
        this.buildCheckpointConfig(
          session.id,
          compareToCheckpointNs ?? checkpointNs,
          options.compareToCheckpointId,
        ),
      );

      if (!comparisonTuple) {
        throw new Error(
          `Runtime checkpoint ${options.compareToCheckpointId ?? "<latest>"} was not found in namespace ${(compareToCheckpointNs ?? checkpointNs) || "<root>"}.`,
        );
      }
    }

    const mappedLatestSnapshot = await this.loadAuditSnapshot(
      session.id,
      checkpointNs,
    );
    const selectedSnapshot = options.checkpointId
      ? await this.loadAuditSnapshot(
          session.id,
          checkpointNs,
          options.checkpointId,
        )
      : undefined;
    const namespaces = await this.loadRuntimeNamespaces(session.id);
    const namespaceCheckpointIds = await this.loadCheckpointIds(
      session.id,
      checkpointNs,
    );
    const workerTelemetry = await this.loadRuntimeAuditWorkerTelemetry(
      session.id,
      checkpointNs,
    );
    const replay = buildRuntimeAuditReplay(
      checkpointNs,
      namespaceCheckpointIds,
      selectedSnapshot?.checkpointId ?? mappedLatestSnapshot.checkpointId,
    );
    const comparison =
      selectedSnapshot &&
      (options.compareToCheckpointId || compareToCheckpointNs !== undefined)
        ? this.buildAuditComparison(
            selectedSnapshot,
            await this.loadAuditSnapshot(
              session.id,
              compareToCheckpointNs ?? checkpointNs,
              options.compareToCheckpointId,
            ),
          )
        : undefined;

    return {
      sessionId: session.id,
      caseId: session.caseId,
      caseTitle: session.caseTitle,
      status:
        mappedLatestSnapshot.session?.status ??
        selectedSnapshot?.session?.status ??
        session.status,
      runtime:
        mappedLatestSnapshot.runtime ??
        selectedSnapshot?.runtime ??
        ensureRuntimeState(session),
      checkpointing: {
        backend: this.databaseService.isEnabled() ? "postgres" : "memory",
        threadId: session.id,
        checkpointNs,
        checkpointCount,
        returnedCheckpointCount: checkpoints.length,
        truncated: checkpointCount > checkpoints.length,
        ...(checkpoints[0]
          ? { latestCheckpointId: checkpoints[0].checkpointId }
          : {}),
        ...(options.checkpointId
          ? { selectedCheckpointId: options.checkpointId }
          : {}),
        ...(options.beforeCheckpointId
          ? { beforeCheckpointId: options.beforeCheckpointId }
          : {}),
      },
      namespaces,
      checkpoints,
      workerTelemetry,
      ...(selectedSnapshot ? { selectedSnapshot } : {}),
      ...(comparison ? { comparison } : {}),
      ...(replay ? { replay } : {}),
    };
  }

  async getRuntimeWorkerTelemetry(
    threadId: string,
    checkpointNs = "",
  ): Promise<InvestigationRuntimeAuditWorkerTelemetry> {
    return this.loadRuntimeAuditWorkerTelemetry(threadId, checkpointNs);
  }

  summarizeCaseRuntimeTelemetry(
    caseId: string,
    caseTitle: string,
    sourceSessionId: string,
    sessionCount: number,
    entries: CaseRuntimeTelemetryEntry[],
  ): InvestigationRuntimeAuditCaseTelemetry {
    return summarizeCaseRuntimeWorkerTelemetry(
      caseId,
      caseTitle,
      sourceSessionId,
      sessionCount,
      entries,
    );
  }

  async createRuntimeFork(
    session: InvestigationSession,
    options: CreateRuntimeForkOptions = {},
  ): Promise<CreateRuntimeForkResult> {
    const sourceCheckpointNs = getCheckpointNamespaceValue(
      options.sourceCheckpointNs,
    );
    const sourceTuple = await this.checkpointer.getTuple(
      this.buildCheckpointConfig(
        session.id,
        sourceCheckpointNs,
        options.checkpointId,
      ),
    );

    if (!sourceTuple) {
      throw new Error(
        `Runtime checkpoint ${options.checkpointId ?? "<latest>"} was not found in namespace ${sourceCheckpointNs || "<root>"}.`,
      );
    }

    const chain = await this.loadCheckpointChain(sourceTuple);
    const forkCheckpointNs = this.createForkCheckpointNamespace();
    let latestForkConfig: Parameters<BaseCheckpointSaver["put"]>[0] =
      this.buildCheckpointConfig(session.id, forkCheckpointNs);
    let checkpointCount = 0;

    for (const tuple of chain) {
      const metadata = {
        ...(tuple.metadata ?? {
          source: "fork",
          step: checkpointCount,
          parents: {},
        }),
        [FORK_SOURCE_CHECKPOINT_NS_KEY]: sourceCheckpointNs,
        [FORK_SOURCE_CHECKPOINT_ID_KEY]: sourceTuple.checkpoint.id,
      } as CheckpointMetadata;

      latestForkConfig = await this.checkpointer.put(
        latestForkConfig,
        tuple.checkpoint,
        metadata,
        tuple.checkpoint.channel_versions,
      );
      checkpointCount += 1;

      const writesByTask = new Map<string, Array<[string, unknown]>>();

      for (const [taskId, channel, value] of tuple.pendingWrites ?? []) {
        const writes = writesByTask.get(taskId) ?? [];

        writes.push([channel, value]);
        writesByTask.set(taskId, writes);
      }

      for (const [taskId, writes] of writesByTask) {
        await this.checkpointer.putWrites(latestForkConfig, writes, taskId);
      }
    }

    const snapshot = this.mapStateSnapshotToAudit(
      await this.graph.getState(latestForkConfig),
    );
    const fork: InvestigationRuntimeForkInfo = {
      checkpointNs: forkCheckpointNs,
      sourceCheckpointNs,
      sourceCheckpointId: sourceTuple.checkpoint.id,
      checkpointCount,
      latestCheckpointId: snapshot.checkpointId,
    };

    return {
      sessionId: session.id,
      caseId: session.caseId,
      caseTitle: session.caseTitle,
      fork,
      snapshot,
    };
  }

  async pruneRuntimeForks(
    session: InvestigationSession,
    options: PruneRuntimeForksOptions = {},
  ): Promise<PruneRuntimeForksResult> {
    const namespaces = await this.loadRuntimeNamespaces(session.id);
    const knownNamespaces = new Set(
      namespaces.map((namespace) => namespace.checkpointNs),
    );
    const keepNamespaces = new Set(
      (options.keepCheckpointNs ?? [])
        .map((checkpointNs) => getCheckpointNamespaceValue(checkpointNs))
        .filter(
          (checkpointNs) =>
            checkpointNs && isForkCheckpointNamespace(checkpointNs),
        ),
    );

    for (const checkpointNs of keepNamespaces) {
      if (!knownNamespaces.has(checkpointNs)) {
        throw new Error(
          `Runtime namespace ${checkpointNs} was not found for this session.`,
        );
      }
    }

    const prunedCheckpointNs: string[] = [];

    for (const namespace of namespaces) {
      if (namespace.kind !== "fork") {
        continue;
      }

      if (keepNamespaces.has(namespace.checkpointNs)) {
        continue;
      }

      await this.checkpointer.deleteNamespace(
        session.id,
        namespace.checkpointNs,
      );
      prunedCheckpointNs.push(namespace.checkpointNs);
    }

    return {
      sessionId: session.id,
      caseId: session.caseId,
      caseTitle: session.caseTitle,
      prunedCheckpointNs,
      namespaces: await this.loadRuntimeNamespaces(session.id),
    };
  }

  async handleMessage(
    caseDefinition: CaseDefinition,
    session: InvestigationSession,
    command: SendMessageCommand,
  ): Promise<SendMessageResult> {
    const result = await this.graph.invoke(
      {
        caseDefinition,
        session,
        action: "message",
        messageCommand: command,
        accusationInput: null,
        preparedTurn: null,
        replyContent: "",
        replyTrace: null,
        sendMessageResult: null,
        accusationResult: null,
        messageFlowStage: null,
        accusationFlowStage: null,
        sceneFlowKind: null,
        sceneSemantics: null,
        sceneFlowStage: null,
        workerRoute: null,
        workerStepCount: null,
        playerChoiceResume: null,
        playerChoiceResult: null,
        playerChoiceRoute: null,
        playerChoiceStage: null,
        accusationReviewResume: null,
        accusationReviewResult: null,
        accusationReviewStage: null,
      },
      {
        configurable: {
          thread_id: session.id,
        },
      },
    );

    if (!result.sendMessageResult) {
      throw new Error("Runtime graph did not produce a message result.");
    }

    return result.sendMessageResult;
  }

  async handleAccusation(
    caseDefinition: CaseDefinition,
    session: InvestigationSession,
    suspectId: string,
    rationale: string,
  ): Promise<AccusationResult> {
    const result = await this.graph.invoke(
      {
        caseDefinition,
        session,
        action: "accusation",
        messageCommand: null,
        accusationInput: {
          suspectId,
          rationale,
        },
        preparedTurn: null,
        replyContent: "",
        replyTrace: null,
        sendMessageResult: null,
        accusationResult: null,
        messageFlowStage: null,
        accusationFlowStage: null,
        sceneFlowKind: null,
        sceneSemantics: null,
        sceneFlowStage: null,
        workerRoute: null,
        workerStepCount: null,
        playerChoiceResume: null,
        playerChoiceResult: null,
        playerChoiceRoute: null,
        playerChoiceStage: null,
        accusationReviewResume: null,
        accusationReviewResult: null,
        accusationReviewStage: null,
      },
      {
        configurable: {
          thread_id: session.id,
        },
      },
    );

    if (!result.accusationResult) {
      throw new Error("Runtime graph did not produce an accusation result.");
    }

    return result.accusationResult;
  }

  async requestPlayerChoiceInterrupt(
    caseDefinition: CaseDefinition,
    session: InvestigationSession,
  ): Promise<RequestPlayerChoiceInterruptResult> {
    const result = await this.graph.invoke(
      {
        caseDefinition,
        session,
        action: "interrupt_player_choice",
        messageCommand: null,
        accusationInput: null,
        preparedTurn: null,
        replyContent: "",
        replyTrace: null,
        sendMessageResult: null,
        accusationResult: null,
        messageFlowStage: null,
        accusationFlowStage: null,
        sceneFlowKind: null,
        sceneSemantics: null,
        sceneFlowStage: null,
        workerRoute: null,
        workerStepCount: null,
        playerChoiceResume: null,
        playerChoiceResult: null,
        playerChoiceRoute: null,
        playerChoiceStage: null,
        accusationReviewResume: null,
        accusationReviewResult: null,
        accusationReviewStage: null,
      },
      {
        configurable: {
          thread_id: session.id,
        },
      },
    );
    const pendingInterrupt = result.session.runtime?.pendingInterrupt;

    if (!pendingInterrupt || pendingInterrupt.kind !== "player_choice") {
      throw new Error("Runtime graph did not stage a player choice interrupt.");
    }

    return {
      session: result.session,
      interrupt: pendingInterrupt,
    };
  }

  async resumePlayerChoiceInterrupt(
    sessionId: string,
    choiceId: string,
  ): Promise<ResumePlayerChoiceInterruptResult> {
    const result = await this.graph.invoke(
      new Command({
        resume: {
          choiceId,
        },
      }),
      {
        configurable: {
          thread_id: sessionId,
        },
      },
    );

    if (!result.playerChoiceResult) {
      throw new Error(
        "Runtime graph did not resolve the player choice interrupt.",
      );
    }

    return {
      session: result.session,
      choice: result.playerChoiceResult,
    };
  }

  async requestAccusationReviewInterrupt(
    caseDefinition: CaseDefinition,
    session: InvestigationSession,
  ): Promise<RequestAccusationReviewInterruptResult> {
    const result = await this.graph.invoke(
      {
        caseDefinition,
        session,
        action: "interrupt_accusation_review",
        messageCommand: null,
        accusationInput: null,
        preparedTurn: null,
        replyContent: "",
        replyTrace: null,
        sendMessageResult: null,
        accusationResult: null,
        messageFlowStage: null,
        accusationFlowStage: null,
        sceneFlowKind: null,
        sceneSemantics: null,
        sceneFlowStage: null,
        workerRoute: null,
        workerStepCount: null,
        playerChoiceResume: null,
        playerChoiceResult: null,
        playerChoiceRoute: null,
        playerChoiceStage: null,
        accusationReviewResume: null,
        accusationReviewResult: null,
        accusationReviewStage: null,
      },
      {
        configurable: {
          thread_id: session.id,
        },
      },
    );
    const pendingInterrupt = result.session.runtime?.pendingInterrupt;

    if (!pendingInterrupt || pendingInterrupt.kind !== "accusation_review") {
      throw new Error(
        "Runtime graph did not stage an accusation review interrupt.",
      );
    }

    return {
      session: result.session,
      interrupt: pendingInterrupt,
    };
  }

  async resumeAccusationReviewInterrupt(
    sessionId: string,
    suspectId: string,
    rationale: string,
  ): Promise<ResumeAccusationReviewInterruptResult> {
    const result = await this.graph.invoke(
      new Command({
        resume: {
          suspectId,
          rationale,
        },
      }),
      {
        configurable: {
          thread_id: sessionId,
        },
      },
    );

    if (!result.accusationResult) {
      throw new Error(
        "Runtime graph did not resolve the accusation review interrupt.",
      );
    }

    return {
      ...result.accusationResult,
      session: result.session,
      suspectId,
      rationale,
    };
  }

  private async loadAuditSnapshot(
    threadId: string,
    checkpointNs: string,
    checkpointId?: string,
  ): Promise<InvestigationRuntimeAuditSnapshot> {
    return this.mapStateSnapshotToAudit(
      await this.graph.getState(
        this.buildCheckpointConfig(threadId, checkpointNs, checkpointId),
      ),
    );
  }

  private buildAuditComparison(
    selectedSnapshot: InvestigationRuntimeAuditSnapshot,
    compareToSnapshot: InvestigationRuntimeAuditSnapshot,
  ): InvestigationRuntimeAuditComparison {
    const fieldChanges: InvestigationRuntimeAuditFieldChange[] = [];
    const collectionChanges: InvestigationRuntimeAuditCollectionChange[] = [];
    const selectedRuntime = selectedSnapshot.runtime;
    const compareToRuntime = compareToSnapshot.runtime;
    const selectedSession = selectedSnapshot.session;
    const compareToSession = compareToSnapshot.session;
    const selectedTaskMap = getSnapshotTaskMap(selectedSnapshot);
    const compareToTaskMap = getSnapshotTaskMap(compareToSnapshot);
    const comparableValueKeys = [
      "action",
      "messageFlowStage",
      "accusationFlowStage",
      "sceneFlowKind",
      "sceneSemantics",
      "sceneFlowStage",
      "workerRoute",
      "workerStepCount",
      "playerChoiceRoute",
      "playerChoiceStage",
      "accusationReviewStage",
      "replyContent",
      "replyTrace",
    ] as const;

    pushFieldChange(
      fieldChanges,
      "metadata.source",
      selectedSnapshot.metadata.source,
      compareToSnapshot.metadata.source,
    );
    pushFieldChange(
      fieldChanges,
      "metadata.step",
      selectedSnapshot.metadata.step,
      compareToSnapshot.metadata.step,
    );

    pushFieldChange(
      fieldChanges,
      "runtime.phase",
      selectedRuntime?.phase,
      compareToRuntime?.phase,
    );
    pushFieldChange(
      fieldChanges,
      "runtime.turn",
      selectedRuntime?.turn,
      compareToRuntime?.turn,
    );
    pushFieldChange(
      fieldChanges,
      "runtime.currentSceneId",
      selectedRuntime?.currentSceneId,
      compareToRuntime?.currentSceneId,
    );
    pushFieldChange(
      fieldChanges,
      "runtime.activeCharacterId",
      selectedRuntime?.activeCharacterId,
      compareToRuntime?.activeCharacterId,
    );
    pushFieldChange(
      fieldChanges,
      "runtime.lastSceneSummary",
      selectedRuntime?.lastSceneSummary,
      compareToRuntime?.lastSceneSummary,
    );
    pushFieldChange(
      fieldChanges,
      "runtime.pendingInterrupt.kind",
      selectedRuntime?.pendingInterrupt?.kind,
      compareToRuntime?.pendingInterrupt?.kind,
    );

    const trustCharacterIds = new Set([
      ...Object.keys(selectedRuntime?.trustByCharacter ?? {}),
      ...Object.keys(compareToRuntime?.trustByCharacter ?? {}),
    ]);

    for (const characterId of trustCharacterIds) {
      pushFieldChange(
        fieldChanges,
        `runtime.trustByCharacter.${characterId}`,
        selectedRuntime?.trustByCharacter?.[characterId],
        compareToRuntime?.trustByCharacter?.[characterId],
      );
    }

    const suspicionCharacterIds = new Set([
      ...Object.keys(selectedRuntime?.suspicionByCharacter ?? {}),
      ...Object.keys(compareToRuntime?.suspicionByCharacter ?? {}),
    ]);

    for (const characterId of suspicionCharacterIds) {
      pushFieldChange(
        fieldChanges,
        `runtime.suspicionByCharacter.${characterId}`,
        selectedRuntime?.suspicionByCharacter?.[characterId],
        compareToRuntime?.suspicionByCharacter?.[characterId],
      );
    }

    pushCollectionChange(
      collectionChanges,
      "runtime.journal",
      selectedRuntime?.journal ?? [],
      compareToRuntime?.journal ?? [],
    );
    pushCollectionChange(
      collectionChanges,
      "runtime.pendingChoices",
      (selectedRuntime?.pendingChoices ?? []).map(
        mapSuggestedActionForComparison,
      ),
      (compareToRuntime?.pendingChoices ?? []).map(
        mapSuggestedActionForComparison,
      ),
    );
    pushCollectionChange(
      collectionChanges,
      "runtime.pendingInterrupt.choices",
      (selectedRuntime?.pendingInterrupt?.kind === "player_choice"
        ? selectedRuntime.pendingInterrupt.choices
        : []
      ).map(mapSuggestedActionForComparison),
      (compareToRuntime?.pendingInterrupt?.kind === "player_choice"
        ? compareToRuntime.pendingInterrupt.choices
        : []
      ).map(mapSuggestedActionForComparison),
    );
    pushCollectionChange(
      collectionChanges,
      "runtime.pendingInterrupt.suspects",
      (selectedRuntime?.pendingInterrupt?.kind === "accusation_review"
        ? selectedRuntime.pendingInterrupt.suspects
        : []
      ).map(mapAccusationReviewOptionForComparison),
      (compareToRuntime?.pendingInterrupt?.kind === "accusation_review"
        ? compareToRuntime.pendingInterrupt.suspects
        : []
      ).map(mapAccusationReviewOptionForComparison),
    );

    pushFieldChange(
      fieldChanges,
      "session.status",
      selectedSession?.status,
      compareToSession?.status,
    );
    pushFieldChange(
      fieldChanges,
      "session.lastOutcome",
      selectedSession?.lastOutcome,
      compareToSession?.lastOutcome,
    );
    pushFieldChange(
      fieldChanges,
      "session.messageCount",
      selectedSession?.messages.length ?? 0,
      compareToSession?.messages.length ?? 0,
    );
    pushFieldChange(
      fieldChanges,
      "session.noteCount",
      selectedSession?.notes.length ?? 0,
      compareToSession?.notes.length ?? 0,
    );

    pushCollectionChange(
      collectionChanges,
      "session.unlockedCharacterIds",
      selectedSession?.unlockedCharacterIds ?? [],
      compareToSession?.unlockedCharacterIds ?? [],
    );
    pushCollectionChange(
      collectionChanges,
      "session.unlockedEvidenceIds",
      selectedSession?.unlockedEvidenceIds ?? [],
      compareToSession?.unlockedEvidenceIds ?? [],
    );
    pushCollectionChange(
      collectionChanges,
      "session.flags",
      selectedSession?.flags ?? [],
      compareToSession?.flags ?? [],
    );
    pushCollectionChange(
      collectionChanges,
      "session.notes",
      selectedSession?.notes ?? [],
      compareToSession?.notes ?? [],
    );
    pushCollectionChange(
      collectionChanges,
      "snapshot.next",
      selectedSnapshot.next,
      compareToSnapshot.next,
    );
    pushCollectionChange(
      collectionChanges,
      "snapshot.taskNames",
      Array.from(selectedTaskMap.keys()),
      Array.from(compareToTaskMap.keys()),
    );

    const taskNames = new Set([
      ...selectedTaskMap.keys(),
      ...compareToTaskMap.keys(),
    ]);

    for (const taskName of taskNames) {
      const selectedTask = selectedTaskMap.get(taskName);
      const compareToTask = compareToTaskMap.get(taskName);

      pushFieldChange(
        fieldChanges,
        `snapshot.tasks.${taskName}.interruptCount`,
        selectedTask?.interruptCount,
        compareToTask?.interruptCount,
      );
      pushFieldChange(
        fieldChanges,
        `snapshot.tasks.${taskName}.error`,
        selectedTask?.error,
        compareToTask?.error,
      );
    }

    for (const key of comparableValueKeys) {
      pushFieldChange(
        fieldChanges,
        `values.${key}`,
        selectedSnapshot.values[key],
        compareToSnapshot.values[key],
      );
    }

    const selectedTurn = selectedRuntime?.turn;
    const compareToTurn = compareToRuntime?.turn;
    const selectedMessageCount = selectedSession?.messages.length ?? 0;
    const compareToMessageCount = compareToSession?.messages.length ?? 0;

    return {
      selectedCheckpointId: selectedSnapshot.checkpointId,
      selectedCheckpointNs: selectedSnapshot.checkpointNs,
      compareToCheckpointId: compareToSnapshot.checkpointId,
      compareToCheckpointNs: compareToSnapshot.checkpointNs,
      summary: {
        ...(typeof selectedTurn === "number" ? { selectedTurn } : {}),
        ...(typeof compareToTurn === "number" ? { compareToTurn } : {}),
        ...(typeof selectedTurn === "number" &&
        typeof compareToTurn === "number"
          ? { turnDelta: selectedTurn - compareToTurn }
          : {}),
        selectedMessageCount,
        compareToMessageCount,
        messageDelta: selectedMessageCount - compareToMessageCount,
        fieldChangeCount: fieldChanges.length,
        collectionChangeCount: collectionChanges.length,
      },
      fieldChanges,
      collectionChanges,
    };
  }

  private buildCheckpointConfig(
    threadId: string,
    checkpointNs = "",
    checkpointId?: string,
  ) {
    return {
      configurable: {
        thread_id: threadId,
        checkpoint_ns: checkpointNs,
        ...(checkpointId ? { checkpoint_id: checkpointId } : {}),
      },
    };
  }

  private async loadCheckpointChain(
    latestTuple: CheckpointTuple,
  ): Promise<CheckpointTuple[]> {
    const chain: CheckpointTuple[] = [];
    let current: CheckpointTuple | undefined = latestTuple;

    while (current) {
      chain.push(current);

      if (!current.parentConfig) {
        break;
      }

      current = await this.checkpointer.getTuple(current.parentConfig);
    }

    return chain.reverse();
  }

  private async loadCheckpointIds(
    threadId: string,
    checkpointNs: string,
  ): Promise<string[]> {
    const checkpointIds: string[] = [];

    for await (const tuple of this.checkpointer.list(
      this.buildCheckpointConfig(threadId, checkpointNs),
    )) {
      checkpointIds.push(tuple.checkpoint.id);
    }

    return checkpointIds.reverse();
  }

  private async loadRuntimeAuditWorkerTelemetry(
    threadId: string,
    checkpointNs: string,
  ): Promise<InvestigationRuntimeAuditWorkerTelemetry> {
    const checkpoints: InvestigationRuntimeAuditCheckpoint[] = [];

    for await (const tuple of this.checkpointer.list(
      this.buildCheckpointConfig(threadId, checkpointNs),
    )) {
      checkpoints.push(this.mapCheckpointTupleToAudit(tuple));
    }

    return summarizeRuntimeAuditWorkerTelemetry(checkpointNs, checkpoints);
  }

  private async loadRuntimeNamespaces(
    threadId: string,
  ): Promise<InvestigationRuntimeAuditNamespace[]> {
    const namespacesByCheckpointNs = new Map<
      string,
      InvestigationRuntimeAuditNamespace
    >();

    for await (const tuple of this.checkpointer.list({
      configurable: {
        thread_id: threadId,
      },
    })) {
      const checkpointNs =
        typeof tuple.config.configurable?.checkpoint_ns === "string"
          ? tuple.config.configurable.checkpoint_ns
          : "";

      if (checkpointNs && !isForkCheckpointNamespace(checkpointNs)) {
        continue;
      }

      const metadata = (tuple.metadata ?? {}) as Record<string, unknown>;
      const existingNamespace = namespacesByCheckpointNs.get(checkpointNs);

      if (!existingNamespace) {
        const sourceCheckpointId = getForkSourceCheckpointId(metadata);
        const sourceCheckpointNs = getForkSourceCheckpointNs(metadata);

        namespacesByCheckpointNs.set(checkpointNs, {
          checkpointNs,
          kind: checkpointNs ? "fork" : "root",
          depth: checkpointNs ? 1 : 0,
          checkpointCount: 1,
          latestCheckpointId: tuple.checkpoint.id,
          ...(isForkCheckpointNamespace(checkpointNs) && sourceCheckpointId
            ? {
                sourceCheckpointId,
                sourceCheckpointNs: sourceCheckpointNs ?? "",
              }
            : {}),
        });
        continue;
      }

      existingNamespace.checkpointCount += 1;
    }

    for (const namespace of namespacesByCheckpointNs.values()) {
      namespace.depth = resolveRuntimeNamespaceDepth(
        namespace.checkpointNs,
        namespacesByCheckpointNs,
      );
    }

    return Array.from(namespacesByCheckpointNs.values()).sort((left, right) => {
      if (left.depth !== right.depth) {
        return left.depth - right.depth;
      }

      if (left.checkpointNs === right.checkpointNs) {
        return 0;
      }

      if (!left.checkpointNs) {
        return -1;
      }

      if (!right.checkpointNs) {
        return 1;
      }

      return left.checkpointNs.localeCompare(right.checkpointNs);
    });
  }

  private createForkCheckpointNamespace(): string {
    return `fork:${randomUUID()}`;
  }

  private mapStateSnapshotToAudit(
    snapshot: StateSnapshot,
  ): InvestigationRuntimeAuditSnapshot {
    const checkpointId = snapshot.config.configurable?.checkpoint_id;
    const checkpointNs =
      typeof snapshot.config.configurable?.checkpoint_ns === "string"
        ? snapshot.config.configurable.checkpoint_ns
        : "";
    const parentCheckpointId =
      snapshot.parentConfig?.configurable?.checkpoint_id;
    const metadata = isRecord(snapshot.metadata)
      ? { ...snapshot.metadata }
      : {};
    const values = isRecord(snapshot.values)
      ? { ...snapshot.values }
      : { value: snapshot.values };
    const sessionCandidate = "session" in values ? values.session : undefined;
    const sessionValue = isRecord(sessionCandidate)
      ? (sessionCandidate as unknown as InvestigationSession)
      : undefined;
    const runtime = sessionValue ? ensureRuntimeState(sessionValue) : undefined;
    const tasks: InvestigationRuntimeAuditTask[] = snapshot.tasks.map(
      (task) => ({
        id: task.id,
        name: task.name,
        interruptCount: task.interrupts.length,
        ...(task.error
          ? {
              error:
                task.error instanceof Error
                  ? task.error.message
                  : String(task.error),
            }
          : {}),
      }),
    );

    if (typeof checkpointId !== "string" || !checkpointId) {
      throw new Error("State snapshot is missing checkpoint_id metadata.");
    }

    return {
      checkpointId,
      checkpointNs,
      ...(snapshot.createdAt ? { createdAt: snapshot.createdAt } : {}),
      ...(typeof parentCheckpointId === "string" ? { parentCheckpointId } : {}),
      metadata,
      values,
      next: [...snapshot.next],
      tasks,
      ...(sessionValue ? { session: sessionValue } : {}),
      ...(runtime ? { runtime } : {}),
    };
  }

  private mapCheckpointTupleToAudit(
    tuple: CheckpointTuple,
  ): InvestigationRuntimeAuditCheckpoint {
    const metadata = (tuple.metadata ?? {}) as Record<string, unknown>;
    const parentCheckpointId = tuple.parentConfig?.configurable?.checkpoint_id;
    const source =
      metadata.source === "input" ||
      metadata.source === "loop" ||
      metadata.source === "update" ||
      metadata.source === "fork"
        ? metadata.source
        : undefined;
    const step = metadata.step;

    return {
      checkpointId: tuple.checkpoint.id,
      checkpointNs:
        typeof tuple.config.configurable?.checkpoint_ns === "string"
          ? tuple.config.configurable.checkpoint_ns
          : "",
      createdAt: tuple.checkpoint.ts,
      ...(typeof source === "string" ? { source } : {}),
      ...(typeof step === "number" ? { step } : {}),
      ...(typeof parentCheckpointId === "string" ? { parentCheckpointId } : {}),
      metadata: { ...metadata },
      channelValues: { ...tuple.checkpoint.channel_values },
      channelVersions: { ...tuple.checkpoint.channel_versions },
      versionsSeen: Object.fromEntries(
        Object.entries(tuple.checkpoint.versions_seen).map(
          ([node, versions]) => [node, { ...versions }],
        ),
      ),
      pendingWrites: (tuple.pendingWrites ?? []).map(
        ([taskId, channel, value]) => ({
          taskId,
          channel,
          value,
        }),
      ),
    };
  }
}
