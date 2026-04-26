import { resolve } from "node:path";

import {
  AccusationResult,
  CaseDefinition,
  CharacterReplyRequest,
  CharacterReplyCaseContext,
  CharacterRelationship,
  CaseSummary,
  CharacterSummary,
  EvidenceSummary,
  InvestigationBootstrap,
  InvestigationReplyRuntimeContext,
  InvestigationRuntimePhase,
  InvestigationSceneContext,
  InvestigationRuntimeState,
  InvestigationSession,
  InvestigationSuggestedAction,
  Message,
  MessageMetadata,
  SendMessageCommand,
  SendMessageResult,
  UnlockRule,
} from "@detectives/contracts";
import { loadCaseDefinitionsFromDirectory } from "./case-loader.js";
import {
  buildInvestigationCompanionOpening,
  buildInvestigationCompanionReply,
  isInvestigationCompanion,
  INVESTIGATION_COMPANION_ID,
  withInvestigationCompanion,
} from "./investigation-companion.js";
import { getOffTopicStreak, isOffTopicTurn } from "./conversation-signals.js";

const CASES_DIRECTORY = resolve(__dirname, "..", "cases");
const cases = loadCaseDefinitionsFromDirectory(CASES_DIRECTORY).map(
  withInvestigationCompanion,
);

type RuntimeAction = "synchronize" | "message" | "accusation";

type RuntimeSceneTransitionAction = RuntimeAction | "player_choice";

export interface InvestigationResolvedRuntimeScene {
  phase: InvestigationRuntimePhase;
  currentSceneId: string;
  scene: InvestigationSceneContext;
  activeCharacterId?: string;
}

export type InvestigationRuntimeSceneTransition =
  | {
      action: RuntimeAction;
      activeCharacterId?: string;
    }
  | {
      action: "player_choice";
      choice: InvestigationSuggestedAction;
    };

const SCENE_TONE_BY_KIND: Record<InvestigationRuntimePhase, string> = {
  briefing: "urgent and orienting",
  fieldwork: "exploratory and methodical",
  interrogation: "tense and surgical",
  analysis: "analytical and skeptical",
  accusation: "confrontational and high-stakes",
  resolution: "closing and conclusive",
};

const ALLOWED_RUNTIME_SCENE_TRANSITIONS: Record<
  InvestigationRuntimePhase,
  InvestigationRuntimePhase[]
> = {
  briefing: [
    "briefing",
    "fieldwork",
    "interrogation",
    "analysis",
    "accusation",
    "resolution",
  ],
  fieldwork: [
    "fieldwork",
    "interrogation",
    "analysis",
    "accusation",
    "resolution",
  ],
  interrogation: [
    "fieldwork",
    "interrogation",
    "analysis",
    "accusation",
    "resolution",
  ],
  analysis: ["analysis", "interrogation", "accusation", "resolution"],
  accusation: ["analysis", "accusation", "resolution"],
  resolution: ["resolution"],
};

function isUnlockedNonCompanionCharacter(
  session: InvestigationSession,
  characterId?: string,
): characterId is string {
  return Boolean(
    characterId &&
    characterId !== INVESTIGATION_COMPANION_ID &&
    session.unlockedCharacterIds.includes(characterId),
  );
}

function canStageAccusationScene(
  currentCase: CaseDefinition,
  session: InvestigationSession,
): boolean {
  const visibleSuspects = currentCase.suspectIds.filter((suspectId) =>
    session.unlockedCharacterIds.includes(suspectId),
  );

  return visibleSuspects.length >= 2 && session.unlockedEvidenceIds.length >= 3;
}

function resolveDefaultProgressPhase(
  session: InvestigationSession,
): InvestigationRuntimePhase {
  if (session.status === "partial" || session.unlockedEvidenceIds.length >= 4) {
    return "analysis";
  }

  if (session.unlockedCharacterIds.length <= 2) {
    return "briefing";
  }

  return "fieldwork";
}

function isPhaseValidForSession(
  currentCase: CaseDefinition,
  session: InvestigationSession,
  phase: InvestigationRuntimePhase,
  activeCharacterId?: string,
): boolean {
  if (phase === "resolution") {
    return session.status === "solved";
  }

  if (phase === "interrogation") {
    return (
      session.status !== "solved" &&
      isUnlockedNonCompanionCharacter(session, activeCharacterId)
    );
  }

  if (phase === "accusation") {
    return (
      session.status !== "solved" &&
      canStageAccusationScene(currentCase, session)
    );
  }

  if (phase === "analysis") {
    return session.status !== "solved";
  }

  if (phase === "briefing") {
    return (
      session.status === "active" && session.unlockedCharacterIds.length <= 2
    );
  }

  return session.status === "active" && session.unlockedCharacterIds.length > 2;
}

function resolvePersistedPhase(
  currentCase: CaseDefinition,
  session: InvestigationSession,
  runtime: InvestigationRuntimeState,
  options: {
    allowInterrogation: boolean;
  } = {
    allowInterrogation: true,
  },
): InvestigationRuntimePhase | undefined {
  if (runtime.phase === "interrogation") {
    if (!options.allowInterrogation) {
      return undefined;
    }

    if (
      isPhaseValidForSession(
        currentCase,
        session,
        "interrogation",
        runtime.activeCharacterId,
      )
    ) {
      return "interrogation";
    }

    return undefined;
  }

  if (
    isPhaseValidForSession(
      currentCase,
      session,
      runtime.phase,
      runtime.activeCharacterId,
    )
  ) {
    return runtime.phase;
  }

  return undefined;
}

function assertSceneTransitionAllowed(
  fromPhase: InvestigationRuntimePhase,
  toPhase: InvestigationRuntimePhase,
  action: RuntimeSceneTransitionAction,
): void {
  if (ALLOWED_RUNTIME_SCENE_TRANSITIONS[fromPhase].includes(toPhase)) {
    return;
  }

  throw new Error(
    `Runtime scene transition ${fromPhase} -> ${toPhase} is not allowed for action ${action}.`,
  );
}

function buildSceneContext(
  currentCase: CaseDefinition,
  session: InvestigationSession,
  phase: InvestigationRuntimePhase,
  activeCharacterId?: string,
): InvestigationSceneContext {
  const focusEvidenceIds = session.unlockedEvidenceIds.slice(-2);
  const visibleSuspects = session.unlockedCharacterIds.filter((characterId) =>
    currentCase.suspectIds.includes(characterId),
  );
  const supportingCharacters = session.unlockedCharacterIds.filter(
    (characterId) =>
      characterId !== INVESTIGATION_COMPANION_ID &&
      characterId !== activeCharacterId,
  );

  if (phase === "interrogation" && activeCharacterId) {
    const activeCharacter =
      currentCase.characters.find(
        (character) => character.id === activeCharacterId,
      ) ?? null;

    return {
      id: `scene-interrogation:${activeCharacterId}`,
      kind: phase,
      label: `Interrogation: ${activeCharacter?.name ?? activeCharacterId}`,
      objective: `Pressure ${activeCharacter?.name ?? activeCharacterId} on verifiable contradictions without breaking canon.`,
      tone: SCENE_TONE_BY_KIND[phase],
      focusCharacterIds: [activeCharacterId],
      focusEvidenceIds,
    };
  }

  if (phase === "resolution") {
    return {
      id: "scene-resolution",
      kind: phase,
      label: "Resolution",
      objective:
        "Close the active theory with the confirmed version of events.",
      tone: SCENE_TONE_BY_KIND[phase],
      focusCharacterIds: [],
      focusEvidenceIds,
    };
  }

  if (phase === "accusation") {
    return {
      id: "scene-accusation",
      kind: phase,
      label: "Accusation",
      objective:
        "Stress-test one suspect with the contradictions and evidence already visible.",
      tone: SCENE_TONE_BY_KIND[phase],
      focusCharacterIds: visibleSuspects.slice(0, 3),
      focusEvidenceIds,
    };
  }

  if (phase === "analysis") {
    return {
      id: "scene-analysis",
      kind: phase,
      label: "Analysis Board",
      objective:
        "Cross evidence, motives, and timings before opening another front.",
      tone: SCENE_TONE_BY_KIND[phase],
      focusCharacterIds: visibleSuspects.slice(0, 3),
      focusEvidenceIds,
    };
  }

  if (phase === "fieldwork") {
    return {
      id: "scene-fieldwork",
      kind: phase,
      label: "Fieldwork",
      objective: "Open a new lead and tie it to something already unlocked.",
      tone: SCENE_TONE_BY_KIND[phase],
      focusCharacterIds: supportingCharacters.slice(0, 2),
      focusEvidenceIds,
    };
  }

  return {
    id: "scene-briefing",
    kind: phase,
    label: "Briefing",
    objective:
      "Order the first hypotheses and choose the next productive contact.",
    tone: SCENE_TONE_BY_KIND[phase],
    focusCharacterIds: supportingCharacters.slice(0, 2),
    focusEvidenceIds,
  };
}

export function resolveInvestigationRuntimeScene(
  currentCase: CaseDefinition,
  session: InvestigationSession,
  transition: InvestigationRuntimeSceneTransition,
): InvestigationResolvedRuntimeScene {
  const runtime = session.runtime ?? createInitialRuntimeState(session);
  let phase: InvestigationRuntimePhase;
  let activeCharacterId: string | undefined;

  if (session.status === "solved") {
    phase = "resolution";
  } else if (transition.action === "player_choice") {
    const { choice } = transition;

    if (choice.kind === "contact_character") {
      if (!isUnlockedNonCompanionCharacter(session, choice.targetId)) {
        throw new Error(
          "Player choice cannot enter interrogation with a locked character.",
        );
      }

      phase = "interrogation";
      activeCharacterId = choice.targetId;
    } else if (choice.kind === "review_evidence") {
      if (
        !choice.targetId ||
        !session.unlockedEvidenceIds.includes(choice.targetId)
      ) {
        throw new Error(
          "Player choice cannot enter analysis with locked evidence.",
        );
      }

      phase = "analysis";
    } else {
      if (!canStageAccusationScene(currentCase, session)) {
        throw new Error(
          "Player choice cannot enter accusation without enough visible evidence.",
        );
      }

      phase = "accusation";
    }
  } else if (
    transition.action === "message" &&
    isUnlockedNonCompanionCharacter(session, transition.activeCharacterId)
  ) {
    phase = "interrogation";
    activeCharacterId = transition.activeCharacterId;
  } else if (transition.action === "accusation") {
    phase = session.status === "partial" ? "analysis" : "accusation";
  } else {
    phase =
      resolvePersistedPhase(currentCase, session, runtime, {
        allowInterrogation: transition.action !== "message",
      }) ?? resolveDefaultProgressPhase(session);

    activeCharacterId =
      phase === "interrogation" ? runtime.activeCharacterId : undefined;
  }

  assertSceneTransitionAllowed(runtime.phase, phase, transition.action);

  const scene = buildSceneContext(
    currentCase,
    session,
    phase,
    activeCharacterId,
  );

  return {
    phase,
    currentSceneId: scene.id,
    scene,
    ...(activeCharacterId ? { activeCharacterId } : {}),
  };
}

export function createReplyRuntimeContext(
  currentCase: CaseDefinition,
  session: InvestigationSession,
  action: RuntimeAction,
  activeCharacterId?: string,
): InvestigationReplyRuntimeContext {
  const baseRuntime = session.runtime ?? createInitialRuntimeState(session);
  const sceneContext = resolveInvestigationRuntimeScene(currentCase, session, {
    action,
    ...(activeCharacterId ? { activeCharacterId } : {}),
  });

  return {
    phase: sceneContext.phase,
    turn: baseRuntime.turn + (action === "synchronize" ? 0 : 1),
    currentSceneId: sceneContext.currentSceneId,
    scene: sceneContext.scene,
    ...(sceneContext.activeCharacterId
      ? { activeCharacterId: sceneContext.activeCharacterId }
      : {}),
    ...(baseRuntime.lastSceneSummary
      ? { lastSceneSummary: baseRuntime.lastSceneSummary }
      : {}),
  };
}

export function createInitialRuntimeState(
  session: InvestigationSession,
): InvestigationRuntimeState {
  const activeCharacterId = session.messages.at(-1)?.characterId;

  return {
    threadId: session.id,
    phase: "briefing",
    turn: 0,
    currentSceneId: "scene-briefing",
    journal: session.notes.slice(0, 1),
    pendingChoices: [],
    trustByCharacter: {},
    suspicionByCharacter: {},
    ...(typeof activeCharacterId === "string" ? { activeCharacterId } : {}),
  };
}

export function getCaseDefinition(caseId: string): CaseDefinition {
  const currentCase = cases.find((entry) => entry.summary.id === caseId);

  if (!currentCase) {
    throw new Error(`Unknown case: ${caseId}`);
  }

  return currentCase;
}

function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function textIncludesKeyword(normalizedContent: string, keyword: string): boolean {
  return normalizedContent.includes(normalizeText(keyword));
}

function ruleMatchesMessageTurn(
  rule: UnlockRule,
  session: InvestigationSession,
  command: SendMessageCommand,
): boolean {
  const normalizedContent = normalizeText(command.content);

  if (!rule.trigger) {
    return (
      rule.characterId === command.characterId &&
      rule.keywords.some((keyword) => textIncludesKeyword(normalizedContent, keyword))
    );
  }

  if (rule.trigger.type !== "keyword") {
    return false;
  }

  const anyKeywords = rule.trigger.anyKeywords.length > 0
    ? rule.trigger.anyKeywords
    : rule.keywords;
  const requiredEvidenceIds = rule.trigger.requiredEvidenceIds ?? [];
  const requiredFlags = rule.trigger.requiredFlags ?? [];

  return (
    rule.trigger.characterId === command.characterId &&
    anyKeywords.some((keyword) => textIncludesKeyword(normalizedContent, keyword)) &&
    (rule.trigger.allKeywords ?? []).every((keyword) =>
      textIncludesKeyword(normalizedContent, keyword),
    ) &&
    requiredEvidenceIds.every((evidenceId) =>
      session.unlockedEvidenceIds.includes(evidenceId),
    ) &&
    requiredFlags.every((flag) => session.flags.includes(flag))
  );
}

function createMessage(
  author: Message["author"],
  content: string,
  characterId?: string,
  metadata?: MessageMetadata,
): Message {
  return {
    id: crypto.randomUUID(),
    author,
    content,
    createdAt: new Date().toISOString(),
    ...(characterId ? { characterId } : {}),
    ...(metadata ? { metadata } : {}),
  };
}

function ensureUnique(values: string[]): string[] {
  return Array.from(new Set(values));
}

function getCharacterMap(
  currentCase: CaseDefinition,
): Map<string, CharacterSummary> {
  return new Map(
    currentCase.characters.map((character) => [character.id, character]),
  );
}

function getEvidenceMap(
  currentCase: CaseDefinition,
): Map<string, EvidenceSummary> {
  return new Map(
    currentCase.evidence.map((evidence) => [evidence.id, evidence]),
  );
}

function getUnlockedCharacters(
  currentCase: CaseDefinition,
  session: InvestigationSession,
): CharacterSummary[] {
  const characterMap = getCharacterMap(currentCase);

  return session.unlockedCharacterIds
    .map((characterId) => characterMap.get(characterId))
    .filter((character): character is CharacterSummary => Boolean(character));
}

function getUnlockedEvidence(
  currentCase: CaseDefinition,
  session: InvestigationSession,
): EvidenceSummary[] {
  const evidenceMap = getEvidenceMap(currentCase);

  return session.unlockedEvidenceIds
    .map((evidenceId) => evidenceMap.get(evidenceId))
    .filter((evidence): evidence is EvidenceSummary => Boolean(evidence));
}

function getRecentThreadMessages(
  session: InvestigationSession,
  characterId: string,
  limit = 6,
): Message[] {
  return session.messages
    .filter((message) => message.characterId === characterId)
    .slice(-limit);
}

function appendUnlocks<T extends { id: string }>(
  existingIds: string[],
  unlockIds: string[],
  items: T[],
): { ids: string[]; added: T[] } {
  const currentIds = new Set(existingIds);
  const itemMap = new Map(items.map((item) => [item.id, item]));
  const added: T[] = [];

  for (const unlockId of unlockIds) {
    if (currentIds.has(unlockId)) {
      continue;
    }

    currentIds.add(unlockId);
    const item = itemMap.get(unlockId);

    if (item) {
      added.push(item);
    }
  }

  return {
    ids: Array.from(currentIds),
    added,
  };
}

export type PreparedMessageTurn = {
  session: InvestigationSession;
  unlockedCharacters: CharacterSummary[];
  unlockedEvidence: EvidenceSummary[];
  systemEvents: string[];
  clientTurnId?: string;
  matchedRuleId?: string;
  offTopic: boolean;
  replyRequest: CharacterReplyRequest;
};

export function listCases(): CaseSummary[] {
  return cases.map((entry) => entry.summary);
}

export function listCaseDefinitions(): CaseDefinition[] {
  return [...cases];
}

export type SessionSynchronizationResult = {
  session: InvestigationSession;
  newMessages: Message[];
  changed: boolean;
};

export {
  getOffTopicStreak,
  hasInvestigationSignal,
  isOffTopicTurn,
} from "./conversation-signals.js";
export { INVESTIGATION_COMPANION_ID } from "./investigation-companion.js";

function createCaseReplyContext(
  currentCase: CaseDefinition,
): CharacterReplyCaseContext {
  return {
    promptProfile: currentCase.promptProfile,
    allCharacters: [...currentCase.characters],
    allEvidence: [...currentCase.evidence],
    localReplyAddenda: { ...currentCase.localReplyAddenda },
    offTopicRedirects: { ...currentCase.offTopicRedirects },
    characterRelationships: structuredClone(currentCase.characterRelationships),
    characterDialoguePolicies: structuredClone(
      currentCase.characterDialoguePolicies,
    ),
  };
}

export function hydrateInvestigationForCase(
  currentCase: CaseDefinition,
  session: InvestigationSession,
): InvestigationBootstrap {
  const caseWithCompanion = withInvestigationCompanion(currentCase);
  const synchronized = synchronizeSessionForCase(caseWithCompanion, session);

  return {
    case: caseWithCompanion.summary,
    characters: getUnlockedCharacters(caseWithCompanion, synchronized.session),
    evidence: getUnlockedEvidence(caseWithCompanion, synchronized.session),
    suspectIds: [...caseWithCompanion.suspectIds],
    session: synchronized.session,
  };
}

export function hydrateInvestigation(
  session: InvestigationSession,
): InvestigationBootstrap {
  const currentCase = getCaseDefinition(session.caseId);

  return hydrateInvestigationForCase(currentCase, session);
}

export function startInvestigationForCase(
  currentCase: CaseDefinition,
): InvestigationBootstrap {
  const caseWithCompanion = withInvestigationCompanion(currentCase);
  const session: InvestigationSession = {
    id: crypto.randomUUID(),
    caseId: caseWithCompanion.summary.id,
    caseTitle: caseWithCompanion.summary.title,
    status: "active",
    unlockedCharacterIds: [...caseWithCompanion.initialCharacterIds],
    unlockedEvidenceIds: [...caseWithCompanion.initialEvidenceIds],
    flags: [],
    notes: [...caseWithCompanion.initialNotes],
    messages: [createMessage("system", caseWithCompanion.openingMessage)],
  };
  session.runtime = createInitialRuntimeState(session);

  return hydrateInvestigationForCase(
    caseWithCompanion,
    synchronizeSessionForCase(caseWithCompanion, session).session,
  );
}

export function startInvestigation(caseId: string): InvestigationBootstrap {
  return startInvestigationForCase(getCaseDefinition(caseId));
}

export function prepareMessageTurnForCase(
  currentCase: CaseDefinition,
  session: InvestigationSession,
  command: SendMessageCommand,
): PreparedMessageTurn {
  const caseWithCompanion = withInvestigationCompanion(currentCase);
  const synchronized = synchronizeSessionForCase(caseWithCompanion, session);

  return prepareSynchronizedMessageTurn(
    caseWithCompanion,
    synchronized.session,
    command,
  );
}

export function prepareSynchronizedMessageTurn(
  currentCase: CaseDefinition,
  synchronizedSession: InvestigationSession,
  command: SendMessageCommand,
): PreparedMessageTurn {
  const caseWithCompanion = withInvestigationCompanion(currentCase);

  if (!synchronizedSession.unlockedCharacterIds.includes(command.characterId)) {
    throw new Error("Character is not unlocked for this investigation.");
  }

  const matchedRule = caseWithCompanion.rules.find(
    (rule) => ruleMatchesMessageTurn(rule, synchronizedSession, command),
  );

  const nextSession: InvestigationSession = {
    ...synchronizedSession,
    unlockedCharacterIds: [...synchronizedSession.unlockedCharacterIds],
    unlockedEvidenceIds: [...synchronizedSession.unlockedEvidenceIds],
    flags: [...synchronizedSession.flags],
    notes: [...synchronizedSession.notes],
    messages: [...synchronizedSession.messages],
  };

  const unlockedCharacters = appendUnlocks(
    nextSession.unlockedCharacterIds,
    matchedRule && !nextSession.flags.includes(matchedRule.id)
      ? matchedRule.unlockCharacterIds
      : [],
    caseWithCompanion.characters,
  );
  nextSession.unlockedCharacterIds = unlockedCharacters.ids;

  const unlockedEvidence = appendUnlocks(
    nextSession.unlockedEvidenceIds,
    matchedRule && !nextSession.flags.includes(matchedRule.id)
      ? matchedRule.unlockEvidenceIds
      : [],
    caseWithCompanion.evidence,
  );
  nextSession.unlockedEvidenceIds = unlockedEvidence.ids;

  const systemEvents: string[] = [];
  const replyCharacter = getCharacterMap(caseWithCompanion).get(
    command.characterId,
  ) ?? {
    id: command.characterId,
    name: command.characterId,
    role: "unknown",
    demeanor: "neutral",
    voice: "directa",
  };
  const visibleUnlockedCharacters = getUnlockedCharacters(
    caseWithCompanion,
    nextSession,
  );
  const visibleUnlockedEvidence = getUnlockedEvidence(
    caseWithCompanion,
    nextSession,
  );
  const visibleCharacterIds = new Set(
    visibleUnlockedCharacters.map((character) => character.id),
  );
  const runtimeContext = createReplyRuntimeContext(
    caseWithCompanion,
    nextSession,
    "message",
    replyCharacter.id,
  );
  const offTopic =
    !matchedRule &&
    isOffTopicTurn({
      character: replyCharacter,
      playerMessage: command.content,
      unlockedCharacters: visibleUnlockedCharacters,
      unlockedEvidence: visibleUnlockedEvidence,
    });
  const offTopicStreak = offTopic
    ? getOffTopicStreak(nextSession.messages, command.characterId, {
        character: replyCharacter,
        unlockedCharacters: visibleUnlockedCharacters,
        unlockedEvidence: visibleUnlockedEvidence,
      }) + 1
    : 0;
  const offTopicRedirect =
    caseWithCompanion.offTopicRedirects[command.characterId];
  let response = isInvestigationCompanion(command.characterId)
    ? buildInvestigationCompanionReply(
        caseWithCompanion,
        nextSession,
        command.content,
      )
    : offTopic && offTopicRedirect
      ? offTopicRedirect
      : (caseWithCompanion.defaultResponses[command.characterId] ??
        "No tengo nada util que agregar.");

  if (matchedRule) {
    response = matchedRule.response;

    if (!nextSession.flags.includes(matchedRule.id)) {
      nextSession.flags = ensureUnique([...nextSession.flags, matchedRule.id]);
      systemEvents.push(matchedRule.systemEvent);
      nextSession.notes.push(matchedRule.systemEvent);
    }
  }

  nextSession.messages.push(
    createMessage("player", command.content, command.characterId, {
      ...(command.clientTurnId ? { clientTurnId: command.clientTurnId } : {}),
      ...(matchedRule ? { matchedRuleId: matchedRule.id } : {}),
      offTopic,
      offTopicStreak,
    }),
  );

  return {
    session: nextSession,
    unlockedCharacters: unlockedCharacters.added,
    unlockedEvidence: unlockedEvidence.added,
    systemEvents,
    ...(command.clientTurnId ? { clientTurnId: command.clientTurnId } : {}),
    ...(matchedRule ? { matchedRuleId: matchedRule.id } : {}),
    offTopic,
    replyRequest: {
      sessionId: nextSession.id,
      caseId: nextSession.caseId,
      caseTitle: nextSession.caseTitle,
      caseContext: createCaseReplyContext(caseWithCompanion),
      character: replyCharacter,
      runtimeContext,
      relationshipContext: (
        caseWithCompanion.characterRelationships[replyCharacter.id] ?? []
      ).filter((relationship: CharacterRelationship) =>
        visibleCharacterIds.has(relationship.targetCharacterId),
      ),
      playerMessage: command.content,
      unlockedCharacters: visibleUnlockedCharacters,
      unlockedEvidence: visibleUnlockedEvidence,
      recentThreadMessages: getRecentThreadMessages(
        nextSession,
        command.characterId,
      ),
      flags: [...nextSession.flags],
      notes: [...nextSession.notes],
      systemEvents,
      fallbackResponse: response,
      ...(caseWithCompanion.characterDialoguePolicies[replyCharacter.id]
        ? {
            dialoguePolicy:
              caseWithCompanion.characterDialoguePolicies[replyCharacter.id],
          }
        : {}),
      ...(matchedRule ? { matchedRuleResponse: matchedRule.response } : {}),
    },
  };
}

export function sendMessage(
  session: InvestigationSession,
  command: SendMessageCommand,
): SendMessageResult {
  const preparedTurn = prepareMessageTurn(session, command);

  return completeMessageTurn(
    preparedTurn,
    preparedTurn.replyRequest.fallbackResponse,
  );
}

export function prepareMessageTurn(
  session: InvestigationSession,
  command: SendMessageCommand,
): PreparedMessageTurn {
  return prepareMessageTurnForCase(
    getCaseDefinition(session.caseId),
    session,
    command,
  );
}

export function completeMessageTurn(
  preparedTurn: PreparedMessageTurn,
  replyContent: string,
  replyMetadata?: MessageMetadata,
): SendMessageResult {
  const nextSession: InvestigationSession = {
    ...preparedTurn.session,
    unlockedCharacterIds: [...preparedTurn.session.unlockedCharacterIds],
    unlockedEvidenceIds: [...preparedTurn.session.unlockedEvidenceIds],
    flags: [...preparedTurn.session.flags],
    notes: [...preparedTurn.session.notes],
    messages: [...preparedTurn.session.messages],
    ...(preparedTurn.session.lastOutcome
      ? { lastOutcome: preparedTurn.session.lastOutcome }
      : {}),
  };

  nextSession.messages.push(
    createMessage(
      "character",
      replyContent.trim() || preparedTurn.replyRequest.fallbackResponse,
      preparedTurn.replyRequest.character.id,
      {
        ...(preparedTurn.clientTurnId
          ? { clientTurnId: preparedTurn.clientTurnId }
          : {}),
        ...(preparedTurn.matchedRuleId
          ? { matchedRuleId: preparedTurn.matchedRuleId }
          : {}),
        ...(preparedTurn.systemEvents.length > 0
          ? { systemEvents: [...preparedTurn.systemEvents] }
          : {}),
        ...(preparedTurn.unlockedCharacters.length > 0
          ? {
              unlockedCharacterIds: preparedTurn.unlockedCharacters.map(
                (entry) => entry.id,
              ),
            }
          : {}),
        ...(preparedTurn.unlockedEvidence.length > 0
          ? {
              unlockedEvidenceIds: preparedTurn.unlockedEvidence.map(
                (entry) => entry.id,
              ),
            }
          : {}),
        ...(replyMetadata ?? {}),
      },
    ),
  );

  return {
    session: nextSession,
    unlockedCharacters: preparedTurn.unlockedCharacters,
    unlockedEvidence: preparedTurn.unlockedEvidence,
    systemEvents: preparedTurn.systemEvents,
  };
}

export function submitAccusationForCase(
  currentCase: CaseDefinition,
  session: InvestigationSession,
  suspectId: string,
  rationale: string,
): AccusationResult {
  const caseWithCompanion = withInvestigationCompanion(currentCase);

  if (!session.unlockedCharacterIds.includes(suspectId)) {
    throw new Error("Suspect is not unlocked for this investigation.");
  }

  if (!caseWithCompanion.suspectIds.includes(suspectId)) {
    throw new Error("Character is not accusable for this investigation.");
  }

  const nextSession: InvestigationSession = {
    ...session,
    unlockedCharacterIds: [...session.unlockedCharacterIds],
    unlockedEvidenceIds: [...session.unlockedEvidenceIds],
    flags: [...session.flags],
    notes: [...session.notes],
    messages: [...session.messages],
  };

  nextSession.messages.push(
    createMessage(
      "system",
      `Acusacion registrada contra ${suspectId}. Razon aportada: ${rationale}.`,
      undefined,
      {
        accusation: {
          suspectId,
        },
      },
    ),
  );

  const latestMessage = nextSession.messages[nextSession.messages.length - 1];
  const outcome =
    caseWithCompanion.accusationOutcomes.bySuspectId[suspectId] ??
    caseWithCompanion.accusationOutcomes.default;
  const unlockedCharacters = appendUnlocks(
    nextSession.unlockedCharacterIds,
    outcome.unlockCharacterIds,
    caseWithCompanion.characters,
  );
  nextSession.unlockedCharacterIds = unlockedCharacters.ids;
  const unlockedEvidence = appendUnlocks(
    nextSession.unlockedEvidenceIds,
    outcome.unlockEvidenceIds,
    caseWithCompanion.evidence,
  );
  nextSession.unlockedEvidenceIds = unlockedEvidence.ids;
  nextSession.status = outcome.status;
  nextSession.lastOutcome = outcome.summary;
  nextSession.notes.push(outcome.note);

  if (latestMessage) {
    latestMessage.metadata = {
      ...latestMessage.metadata,
      ...(unlockedCharacters.added.length > 0
        ? {
            unlockedCharacterIds: unlockedCharacters.added.map(
              (entry) => entry.id,
            ),
          }
        : {}),
      ...(unlockedEvidence.added.length > 0
        ? {
            unlockedEvidenceIds: unlockedEvidence.added.map(
              (entry) => entry.id,
            ),
          }
        : {}),
      accusation: {
        suspectId,
        verdict: outcome.verdict,
        summary: outcome.summary,
      },
    };
  }

  return {
    verdict: outcome.verdict,
    summary: outcome.summary,
    session: nextSession,
    unlockedCharacters: unlockedCharacters.added,
    unlockedEvidence: unlockedEvidence.added,
  };
}

export function submitAccusation(
  session: InvestigationSession,
  suspectId: string,
  rationale: string,
): AccusationResult {
  return submitAccusationForCase(
    getCaseDefinition(session.caseId),
    session,
    suspectId,
    rationale,
  );
}

export function synchronizeSessionForCase(
  currentCase: CaseDefinition,
  session: InvestigationSession,
): SessionSynchronizationResult {
  const caseWithCompanion = withInvestigationCompanion(currentCase);
  const hasCompanionUnlocked = session.unlockedCharacterIds.includes(
    INVESTIGATION_COMPANION_ID,
  );
  const hasCompanionMessage = session.messages.some(
    (message) => message.characterId === INVESTIGATION_COMPANION_ID,
  );
  const hasPlayerProgress = session.messages.some(
    (message) => message.author === "player" || message.author === "character",
  );

  if (hasCompanionUnlocked && (hasCompanionMessage || hasPlayerProgress)) {
    return {
      session,
      newMessages: [],
      changed: false,
    };
  }

  const nextSession: InvestigationSession = {
    ...session,
    unlockedCharacterIds: hasCompanionUnlocked
      ? [...session.unlockedCharacterIds]
      : [INVESTIGATION_COMPANION_ID, ...session.unlockedCharacterIds],
    unlockedEvidenceIds: [...session.unlockedEvidenceIds],
    flags: [...session.flags],
    notes: [...session.notes],
    messages: [...session.messages],
    ...(session.lastOutcome ? { lastOutcome: session.lastOutcome } : {}),
  };

  const newMessages: Message[] = [];

  if (!hasCompanionMessage && !hasPlayerProgress) {
    const openingMessage = createMessage(
      "character",
      buildInvestigationCompanionOpening(caseWithCompanion, nextSession),
      INVESTIGATION_COMPANION_ID,
    );

    nextSession.messages.push(openingMessage);
    newMessages.push(openingMessage);
  }

  return {
    session: nextSession,
    newMessages,
    changed: !hasCompanionUnlocked || newMessages.length > 0,
  };
}
