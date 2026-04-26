"use client";

import { useEffect, useState, useTransition, type FormEvent } from "react";
import type {
  CaseSummary,
  CharacterSummary,
  EvidenceSummary,
  InvestigationBootstrap,
  InvestigationRuntimeAudit,
  InvestigationSession,
  Message,
} from "@detectives/contracts";
import {
  createRuntimeFork,
  createInvestigation,
  getRememberedInvestigationSession,
  getInvestigation,
  getInvestigationRuntimeAudit,
  postAccusation,
  postMessage,
  resolveApiUrl,
  type RuntimeAuditQuery,
} from "../lib/api";

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

type CaseDeskProps = { cases: CaseSummary[]; offline: boolean };
type Phase = "pick-case" | "loading" | "desk";
type DeskTab = "chats" | "pistas" | "acusacion";
type NoticeTone = "default" | "success" | "warning";
type NoticeState = { text: string; tone: NoticeTone };
type PendingMessageTurn = { id: string; characterId: string; content: string };
type RuntimeAuditSource = NonNullable<RuntimeAuditQuery["source"]>;

/* ------------------------------------------------------------------ */
/*  Constants                                                          */
/* ------------------------------------------------------------------ */

const tabMeta: Record<DeskTab, string> = {
  chats: "Chats",
  pistas: "Pistas",
  acusacion: "Acusación",
};

const statusInfo: Record<
  InvestigationSession["status"],
  { label: string; tag: string; tone?: string }
> = {
  active: { label: "Investigación abierta", tag: "abierta" },
  partial: {
    label: "Acusación incorrecta — la investigación sigue abierta",
    tag: "Pista incorrecta, seguí investigando",
    tone: "warning",
  },
  solved: { label: "Caso resuelto", tag: "Caso cerrado", tone: "success" },
};

const evidenceKindLabel: Record<EvidenceSummary["kind"], string> = {
  document: "Documento",
  image: "Imagen",
  audio: "Audio",
  video: "Video",
};

const DEFAULT_RUNTIME_AUDIT_LIMIT = 25;
const DEFAULT_RUNTIME_AUDIT_QUERY: RuntimeAuditQuery = {
  checkpointNs: "",
  limit: DEFAULT_RUNTIME_AUDIT_LIMIT,
};

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

function mergeById<T extends { id: string }>(current: T[], incoming: T[]) {
  const items = new Map(current.map((item) => [item.id, item]));
  for (const item of incoming) items.set(item.id, item);
  return Array.from(items.values());
}

function labelForMessage(message: Message, characters: CharacterSummary[]) {
  if (message.author === "player") return "Vos";
  if (message.author === "system") return "Central";
  return (
    characters.find((c) => c.id === message.characterId)?.name ?? "Contacto"
  );
}

function characterInitials(name: string) {
  return name
    .split(" ")
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
}

function formatTime(createdAt: string) {
  return new Date(createdAt).toLocaleTimeString("es-AR", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatDateTime(value: string) {
  return new Date(value).toLocaleString("es-AR", {
    dateStyle: "short",
    timeStyle: "medium",
  });
}

function truncate(value: string, max = 80) {
  return value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;
}

function formatFileSize(byteSize: number) {
  if (!Number.isFinite(byteSize) || byteSize <= 0) return null;
  if (byteSize < 1024) return `${byteSize} B`;

  const units = ["KB", "MB", "GB"];
  let size = byteSize / 1024;
  let unitIndex = 0;

  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }

  return `${size >= 10 ? size.toFixed(0) : size.toFixed(1)} ${units[unitIndex]}`;
}

function supportsInlineDocumentPreview(mediaType: string) {
  return (
    mediaType === "application/pdf" ||
    mediaType.startsWith("text/") ||
    mediaType === "application/json"
  );
}

function getEvidenceAssetUrl(evidence: EvidenceSummary) {
  const urlPath = evidence.media?.asset?.urlPath;
  return urlPath ? resolveApiUrl(urlPath) : null;
}

function getEvidenceMediaMessage(evidence: EvidenceSummary) {
  const status = evidence.media?.status ?? "missing";

  switch (status) {
    case "pending":
      return "El archivo fue cargado y todavía se está preparando.";
    case "failed":
      return "No se pudo preparar el archivo asociado a esta evidencia.";
    case "ready":
      return evidence.media?.asset?.urlPath
        ? "Archivo listo para revisar."
        : "El archivo está listo, pero no expone una URL para verlo.";
    default:
      return "Esta evidencia todavía no tiene un archivo asociado.";
  }
}

function getLatestThreadMessage(messages: Message[], characterId: string) {
  return [...messages].reverse().find((m) => m.characterId === characterId);
}

function getPreferredThreadId(
  characters: CharacterSummary[],
  messages: Message[],
) {
  const characterWithLatestMessage = characters
    .map((character) => ({
      id: character.id,
      latestMessage: getLatestThreadMessage(messages, character.id),
    }))
    .filter((entry) => entry.latestMessage)
    .sort((left, right) =>
      (right.latestMessage?.createdAt ?? "").localeCompare(
        left.latestMessage?.createdAt ?? "",
      ),
    )[0];

  return characterWithLatestMessage?.id ?? characters[0]?.id ?? "";
}

function isTimeoutError(error: unknown) {
  return (
    error instanceof Error &&
    (error.name === "TimeoutError" || /timed out|timeout/i.test(error.message))
  );
}

function findCompletedTurn(
  session: InvestigationSession,
  clientTurnId: string,
) {
  return [...session.messages]
    .reverse()
    .find(
      (message) =>
        message.author === "character" &&
        message.metadata?.clientTurnId === clientTurnId,
    );
}

function getCharacterLabel(
  characterId: string | undefined,
  characters: CharacterSummary[],
) {
  if (!characterId) {
    return "sin foco";
  }

  return (
    characters.find((character) => character.id === characterId)?.name ??
    characterId
  );
}

function stringifyDebugValue(value: unknown) {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function formatRuntimeComparisonValue(value: unknown) {
  if (value === undefined) {
    return "sin valor";
  }

  if (typeof value === "string") {
    return truncate(value, 120);
  }

  return truncate(stringifyDebugValue(value), 120);
}

function formatSignedDelta(value: number) {
  return value > 0 ? `+${value}` : String(value);
}

function normalizeRuntimeAuditQuery(
  query: RuntimeAuditQuery,
): RuntimeAuditQuery {
  const normalized: RuntimeAuditQuery = {
    checkpointNs: query.checkpointNs ?? "",
    limit:
      typeof query.limit === "number" && Number.isFinite(query.limit)
        ? Math.max(1, Math.min(query.limit, 200))
        : DEFAULT_RUNTIME_AUDIT_LIMIT,
  };

  if (query.source) {
    normalized.source = query.source;
  }

  if (
    typeof query.step === "number" &&
    Number.isInteger(query.step) &&
    query.step >= 0
  ) {
    normalized.step = query.step;
  }

  if (query.checkpointId) {
    normalized.checkpointId = query.checkpointId;
  }

  if (query.beforeCheckpointId) {
    normalized.beforeCheckpointId = query.beforeCheckpointId;
  }

  if (query.compareToCheckpointNs !== undefined) {
    normalized.compareToCheckpointNs = query.compareToCheckpointNs;
  }

  if (query.compareToCheckpointId) {
    normalized.compareToCheckpointId = query.compareToCheckpointId;
  }

  return normalized;
}

function mergeRuntimeNamespaces(namespaces: string[], nextNamespace: string) {
  return namespaces.includes(nextNamespace)
    ? namespaces
    : [...namespaces, nextNamespace];
}

function getRuntimeNamespaceLabel(checkpointNs: string) {
  return checkpointNs ? truncate(checkpointNs, 40) : "root";
}

function getRuntimeNamespaceChipLabel(
  namespace: InvestigationRuntimeAudit["namespaces"][number],
) {
  if (namespace.kind === "root") {
    return "root";
  }

  return `d${namespace.depth} ${truncate(namespace.checkpointNs, 28)}`;
}

function describeRuntimeNamespace(
  namespace: InvestigationRuntimeAudit["namespaces"][number] | null,
) {
  if (!namespace) {
    return "Sin metadata interna para el namespace activo.";
  }

  if (namespace.kind === "root") {
    return `Namespace canónico del thread con ${namespace.checkpointCount} checkpoints auditables.`;
  }

  return `Fork interno de ${getRuntimeNamespaceLabel(namespace.sourceCheckpointNs ?? "")} sobre ${namespace.sourceCheckpointId ?? "<latest>"} con profundidad ${namespace.depth} y ${namespace.checkpointCount} checkpoints.`;
}

function getRuntimeReplayCompareCheckpointId(
  replay: NonNullable<InvestigationRuntimeAudit["replay"]>,
  checkpointId: string,
) {
  const checkpointIndex = replay.checkpointIds.indexOf(checkpointId);

  if (checkpointIndex <= 0) {
    return undefined;
  }

  return replay.checkpointIds[checkpointIndex - 1];
}

function buildRuntimeReplayQuery(
  replay: NonNullable<InvestigationRuntimeAudit["replay"]>,
  checkpointId: string | undefined,
  compareToCheckpointId: string | undefined,
  limit: number,
): RuntimeAuditQuery {
  const query: RuntimeAuditQuery = {
    checkpointNs: replay.checkpointNs,
    limit,
    ...(checkpointId ? { checkpointId } : {}),
  };

  if (compareToCheckpointId) {
    query.compareToCheckpointNs = replay.checkpointNs;
    query.compareToCheckpointId = compareToCheckpointId;
  }

  return query;
}

/* ------------------------------------------------------------------ */
/*  Component                                                          */
/* ------------------------------------------------------------------ */

export function CaseDesk({ cases, offline }: CaseDeskProps) {
  /* Phase & navigation */
  const [phase, setPhase] = useState<Phase>("pick-case");
  const [showTutorial, setShowTutorial] = useState(false);
  const [activeTab, setActiveTab] = useState<DeskTab>("chats");

  /* Investigation data */
  const [activeCase, setActiveCase] = useState<CaseSummary | null>(null);
  const [session, setSession] = useState<InvestigationSession | null>(null);
  const [characters, setCharacters] = useState<CharacterSummary[]>([]);
  const [evidence, setEvidence] = useState<EvidenceSummary[]>([]);
  const [suspectIds, setSuspectIds] = useState<string[]>([]);

  /* UI selections */
  const [selectedThreadId, setSelectedThreadId] = useState("");
  const [selectedEvidenceId, setSelectedEvidenceId] = useState("");
  const [selectedSuspectId, setSelectedSuspectId] = useState("");
  const [messageDraft, setMessageDraft] = useState("");
  const [rationaleDraft, setRationaleDraft] = useState("");
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [pendingMessageTurn, setPendingMessageTurn] =
    useState<PendingMessageTurn | null>(null);
  const [showRuntimeDebug, setShowRuntimeDebug] = useState(false);
  const [runtimeAudit, setRuntimeAudit] =
    useState<InvestigationRuntimeAudit | null>(null);
  const [runtimeAuditError, setRuntimeAuditError] = useState<string | null>(
    null,
  );
  const [runtimeAuditQuery, setRuntimeAuditQuery] = useState<RuntimeAuditQuery>(
    DEFAULT_RUNTIME_AUDIT_QUERY,
  );
  const [runtimeAuditNamespaces, setRuntimeAuditNamespaces] = useState<
    string[]
  >([""]);
  const [runtimeAuditStepDraft, setRuntimeAuditStepDraft] = useState("");
  const [runtimeCompareNamespaceDraft, setRuntimeCompareNamespaceDraft] =
    useState("");
  const [runtimeReplayAutoCompare, setRuntimeReplayAutoCompare] =
    useState(true);
  const [isPending, startTransition] = useTransition();
  const [isAuditPending, startAuditTransition] = useTransition();

  /* Derived */
  const unlockedCharacters = session
    ? characters.filter((c) => session.unlockedCharacterIds.includes(c.id))
    : [];
  const unlockedEvidence = session
    ? evidence.filter((e) => session.unlockedEvidenceIds.includes(e.id))
    : [];
  const selectedCharacter =
    unlockedCharacters.find((c) => c.id === selectedThreadId) ?? null;
  const selectedEvidenceItem =
    unlockedEvidence.find((e) => e.id === selectedEvidenceId) ??
    unlockedEvidence[0] ??
    null;
  const selectedEvidenceAsset = selectedEvidenceItem?.media?.asset ?? null;
  const selectedEvidenceAssetUrl = selectedEvidenceItem
    ? getEvidenceAssetUrl(selectedEvidenceItem)
    : null;
  const selectedEvidenceMediaMessage = selectedEvidenceItem
    ? getEvidenceMediaMessage(selectedEvidenceItem)
    : null;
  const availableSuspects = unlockedCharacters.filter((character) =>
    suspectIds.includes(character.id),
  );
  const selectedSuspect =
    availableSuspects.find((c) => c.id === selectedSuspectId) ?? null;
  const threadMessages =
    selectedCharacter && session
      ? session.messages.filter((m) => m.characterId === selectedCharacter.id)
      : [];
  const recentNotes = session ? session.notes.slice(-5).reverse() : [];
  const status = session ? statusInfo[session.status] : null;
  const runtime = session?.runtime ?? null;
  const runtimeJournal = runtime ? [...runtime.journal].reverse() : [];
  const pendingRuntimeInterrupt = runtime?.pendingInterrupt ?? null;
  const hasPendingRuntimeInterrupt = Boolean(pendingRuntimeInterrupt);
  const selectedAuditSnapshot = runtimeAudit?.selectedSnapshot ?? null;
  const runtimeComparison = runtimeAudit?.comparison ?? null;
  const runtimeReplay = runtimeAudit?.replay ?? null;
  const auditedRuntime =
    selectedAuditSnapshot?.runtime ?? runtimeAudit?.runtime ?? runtime;
  const visibleRuntimeInterruptItems =
    auditedRuntime?.pendingInterrupt?.kind === "player_choice"
      ? auditedRuntime.pendingInterrupt.choices.map((choice) => ({
          key: choice.id,
          label: choice.label,
        }))
      : auditedRuntime?.pendingInterrupt?.kind === "accusation_review"
        ? auditedRuntime.pendingInterrupt.suspects.map((suspect) => ({
            key: suspect.suspectId,
            label: suspect.label,
          }))
        : (auditedRuntime?.pendingChoices ?? []).map((choice) => ({
            key: choice.id,
            label: choice.label,
          }));
  const selectedAuditCheckpointId =
    selectedAuditSnapshot?.checkpointId ??
    runtimeAudit?.checkpointing.selectedCheckpointId ??
    null;
  const trustEntries = auditedRuntime
    ? Object.entries(auditedRuntime.trustByCharacter)
        .filter(([, score]) => score !== 0)
        .sort((left, right) => right[1] - left[1])
    : [];
  const suspicionEntries = auditedRuntime
    ? Object.entries(auditedRuntime.suspicionByCharacter)
        .filter(([, score]) => score !== 0)
        .sort((left, right) => right[1] - left[1])
    : [];
  const currentRuntimeAuditNamespace = runtimeAuditQuery.checkpointNs ?? "";
  const runtimeNamespaceCatalog =
    runtimeAudit?.namespaces ??
    runtimeAuditNamespaces.map((checkpointNs) => ({
      checkpointNs,
      kind: checkpointNs ? ("fork" as const) : ("root" as const),
      depth: checkpointNs ? 1 : 0,
      checkpointCount: 0,
    }));
  const currentRuntimeNamespaceInfo =
    runtimeNamespaceCatalog.find(
      (namespace) => namespace.checkpointNs === currentRuntimeAuditNamespace,
    ) ?? null;
  const runtimeReplayStep = runtimeReplay
    ? runtimeReplay.currentIndex + 1
    : null;

  /* Sync selections when unlocked data changes */
  useEffect(() => {
    if (
      selectedThreadId &&
      !unlockedCharacters.some((c) => c.id === selectedThreadId)
    ) {
      setSelectedThreadId(unlockedCharacters[0]?.id ?? "");
    }
  }, [selectedThreadId, unlockedCharacters]);

  useEffect(() => {
    if (
      !selectedEvidenceId ||
      !unlockedEvidence.some((e) => e.id === selectedEvidenceId)
    ) {
      setSelectedEvidenceId(unlockedEvidence[0]?.id ?? "");
    }
  }, [selectedEvidenceId, unlockedEvidence]);

  useEffect(() => {
    if (
      !selectedSuspectId ||
      !availableSuspects.some((c) => c.id === selectedSuspectId)
    ) {
      setSelectedSuspectId(availableSuspects[0]?.id ?? "");
    }
  }, [availableSuspects, selectedSuspectId]);

  useEffect(() => {
    if (
      runtimeCompareNamespaceDraft &&
      runtimeAuditNamespaces.includes(runtimeCompareNamespaceDraft)
    ) {
      return;
    }

    setRuntimeCompareNamespaceDraft(currentRuntimeAuditNamespace);
  }, [
    currentRuntimeAuditNamespace,
    runtimeAuditNamespaces,
    runtimeCompareNamespaceDraft,
  ]);

  function resetRuntimeAudit() {
    setRuntimeAudit(null);
    setRuntimeAuditError(null);
  }

  function resetRuntimeAuditNavigation() {
    setRuntimeAuditQuery(DEFAULT_RUNTIME_AUDIT_QUERY);
    setRuntimeAuditNamespaces([""]);
    setRuntimeAuditStepDraft("");
    setRuntimeCompareNamespaceDraft("");
    setRuntimeReplayAutoCompare(true);
  }

  function applySessionUpdate(nextSession: InvestigationSession) {
    setSession(nextSession);
    resetRuntimeAudit();
  }

  async function readRuntimeAudit(sessionId: string, query: RuntimeAuditQuery) {
    const normalizedQuery = normalizeRuntimeAuditQuery(query);
    const audit = await getInvestigationRuntimeAudit(
      sessionId,
      normalizedQuery,
    );

    setRuntimeAudit(audit);
    setRuntimeAuditQuery(normalizedQuery);
    setRuntimeAuditNamespaces((current) => {
      let nextNamespaces = audit.namespaces.map(
        (namespace) => namespace.checkpointNs,
      );

      if (audit.comparison?.compareToCheckpointNs !== undefined) {
        nextNamespaces = mergeRuntimeNamespaces(
          nextNamespaces,
          audit.comparison.compareToCheckpointNs,
        );
      }

      return nextNamespaces;
    });
  }

  function loadRuntimeAudit(
    sessionId: string,
    query: RuntimeAuditQuery = runtimeAuditQuery,
  ) {
    startAuditTransition(async () => {
      try {
        setRuntimeAuditError(null);
        await readRuntimeAudit(sessionId, query);
      } catch (error) {
        setRuntimeAudit(null);
        setRuntimeAuditError(
          error instanceof Error
            ? error.message
            : "No se pudo cargar el runtime audit.",
        );
      }
    });
  }

  useEffect(() => {
    if (!showRuntimeDebug || !session || offline) {
      return;
    }

    loadRuntimeAudit(session.id, runtimeAuditQuery);
  }, [offline, session?.id, session?.runtime?.turn, showRuntimeDebug]);

  /* ---- Handlers ---- */

  function applyBootstrap(bootstrap: InvestigationBootstrap) {
    setActiveCase(bootstrap.case);
    applySessionUpdate(bootstrap.session);
    setCharacters(bootstrap.characters);
    setEvidence(bootstrap.evidence);
    setSuspectIds(bootstrap.suspectIds);
    setSelectedThreadId(
      getPreferredThreadId(bootstrap.characters, bootstrap.session.messages),
    );
    setSelectedEvidenceId(bootstrap.evidence[0]?.id ?? "");
    setSelectedSuspectId(
      bootstrap.characters.find((character) =>
        bootstrap.suspectIds.includes(character.id),
      )?.id ?? "",
    );
    setPendingMessageTurn(null);
    setMessageDraft("");
    setRationaleDraft("");
    setShowRuntimeDebug(false);
    resetRuntimeAuditNavigation();
  }

  function handleSelectCase(caseId: string) {
    if (offline) return;
    setPhase("loading");
    startTransition(async () => {
      try {
        const rememberedSession = getRememberedInvestigationSession(caseId);
        let bootstrap: InvestigationBootstrap;
        let isFirstVisit = false;

        if (rememberedSession) {
          try {
            bootstrap = await getInvestigation(rememberedSession.sessionId);
          } catch {
            bootstrap = await createInvestigation(caseId);
            isFirstVisit = true;
          }
        } else {
          bootstrap = await createInvestigation(caseId);
          isFirstVisit = true;
        }

        applyBootstrap(bootstrap);
        if (isFirstVisit) setShowTutorial(true);
        setActiveTab("chats");
        setPhase("desk");
      } catch {
        setNotice({
          text: "No se pudo cargar la investigación.",
          tone: "warning",
        });
        setPhase("pick-case");
      }
    });
  }

  function handleNewSession() {
    if (offline || !activeCase) return;
    startTransition(async () => {
      try {
        const bootstrap = await createInvestigation(activeCase.id);
        applyBootstrap(bootstrap);
        setActiveTab("chats");
        setNotice({ text: "Nueva investigación creada.", tone: "default" });
      } catch {
        setNotice({ text: "No se pudo crear la sesión.", tone: "warning" });
      }
    });
  }

  function handleRuntimeNamespaceSelect(checkpointNs: string) {
    if (!session || offline || checkpointNs === currentRuntimeAuditNamespace) {
      return;
    }

    const {
      checkpointId: _selectedCheckpointId,
      beforeCheckpointId: _beforeCheckpointId,
      compareToCheckpointId: _compareToCheckpointId,
      compareToCheckpointNs: _compareToCheckpointNs,
      ...baseQuery
    } = runtimeAuditQuery;

    setRuntimeCompareNamespaceDraft(checkpointNs);
    loadRuntimeAudit(session.id, {
      ...baseQuery,
      checkpointNs,
    });
  }

  function handleRuntimeCheckpointSelect(checkpointId: string) {
    if (!session || offline) {
      return;
    }

    loadRuntimeAudit(session.id, {
      ...runtimeAuditQuery,
      checkpointId,
    });
  }

  function handleRuntimeSnapshotReset() {
    if (!session || offline) {
      return;
    }

    const {
      checkpointId: _selectedCheckpointId,
      compareToCheckpointId: _compareToCheckpointId,
      compareToCheckpointNs: _compareToCheckpointNs,
      ...baseQuery
    } = runtimeAuditQuery;

    loadRuntimeAudit(session.id, baseQuery);
  }

  function handleRuntimeFilterSourceChange(value: string) {
    setRuntimeAuditQuery((current) => {
      const nextQuery: RuntimeAuditQuery = {
        ...current,
      };

      if (value) {
        nextQuery.source = value as RuntimeAuditSource;
      } else {
        delete nextQuery.source;
      }

      return nextQuery;
    });
  }

  function handleApplyRuntimeFilters() {
    if (!session || offline) {
      return;
    }

    const nextStepValue = runtimeAuditStepDraft.trim();

    if (nextStepValue) {
      const parsedStep = Number(nextStepValue);

      if (!Number.isInteger(parsedStep) || parsedStep < 0) {
        setNotice({
          text: "El filtro de step tiene que ser un entero mayor o igual a 0.",
          tone: "warning",
        });
        return;
      }

      const {
        checkpointId: _selectedCheckpointId,
        compareToCheckpointId: _compareToCheckpointId,
        compareToCheckpointNs: _compareToCheckpointNs,
        ...baseQuery
      } = runtimeAuditQuery;

      loadRuntimeAudit(session.id, {
        ...baseQuery,
        step: parsedStep,
      });
      return;
    }

    const {
      checkpointId: _selectedCheckpointId,
      compareToCheckpointId: _compareToCheckpointId,
      compareToCheckpointNs: _compareToCheckpointNs,
      step: _step,
      ...baseQuery
    } = runtimeAuditQuery;

    loadRuntimeAudit(session.id, baseQuery);
  }

  function handleClearRuntimeFilters() {
    if (!session || offline) {
      return;
    }

    setRuntimeAuditStepDraft("");
    loadRuntimeAudit(session.id, {
      checkpointNs: currentRuntimeAuditNamespace,
      limit: runtimeAuditQuery.limit ?? DEFAULT_RUNTIME_AUDIT_LIMIT,
    });
  }

  function handleLoadRuntimeComparison() {
    if (!session || offline || !selectedAuditCheckpointId) {
      return;
    }

    loadRuntimeAudit(session.id, {
      ...runtimeAuditQuery,
      checkpointId: selectedAuditCheckpointId,
      compareToCheckpointNs: runtimeCompareNamespaceDraft,
    });
  }

  function handleClearRuntimeComparison() {
    if (!session || offline) {
      return;
    }

    const {
      compareToCheckpointId: _compareToCheckpointId,
      compareToCheckpointNs: _compareToCheckpointNs,
      ...baseQuery
    } = runtimeAuditQuery;

    loadRuntimeAudit(session.id, baseQuery);
  }

  function handleCreateRuntimeFork(checkpointId?: string) {
    if (!session || offline) {
      return;
    }

    startAuditTransition(async () => {
      try {
        setRuntimeAuditError(null);
        const result = await createRuntimeFork(session.id, {
          ...(checkpointId ? { checkpointId } : {}),
          ...(currentRuntimeAuditNamespace
            ? { sourceCheckpointNs: currentRuntimeAuditNamespace }
            : {}),
        });
        const nextQuery = normalizeRuntimeAuditQuery({
          checkpointNs: result.fork.checkpointNs,
          limit: runtimeAuditQuery.limit ?? DEFAULT_RUNTIME_AUDIT_LIMIT,
        });

        setRuntimeAuditNamespaces((current) =>
          mergeRuntimeNamespaces(current, result.fork.checkpointNs),
        );
        setRuntimeAuditStepDraft("");
        await readRuntimeAudit(session.id, nextQuery);
        setNotice({
          text: `Fork interno creado sobre ${getRuntimeNamespaceLabel(result.fork.checkpointNs)}.`,
          tone: "default",
        });
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : "No se pudo crear el fork interno.";

        setRuntimeAuditError(message);
        setNotice({
          text: message,
          tone: "warning",
        });
      }
    });
  }

  function handleRuntimeReplayJump(targetIndex: number) {
    if (!session || offline || !runtimeReplay) {
      return;
    }

    const checkpointId = runtimeReplay.checkpointIds[targetIndex];

    if (!checkpointId) {
      return;
    }

    const compareToCheckpointId = runtimeReplayAutoCompare
      ? getRuntimeReplayCompareCheckpointId(runtimeReplay, checkpointId)
      : undefined;

    loadRuntimeAudit(
      session.id,
      buildRuntimeReplayQuery(
        runtimeReplay,
        checkpointId,
        compareToCheckpointId,
        runtimeAuditQuery.limit ?? DEFAULT_RUNTIME_AUDIT_LIMIT,
      ),
    );
  }

  function handleSendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      offline ||
      !selectedCharacter ||
      !session ||
      !messageDraft.trim() ||
      hasPendingRuntimeInterrupt
    ) {
      return;
    }
    startTransition(async () => {
      const submittedContent = messageDraft.trim();
      const clientTurnId =
        pendingMessageTurn &&
        pendingMessageTurn.characterId === selectedCharacter.id &&
        pendingMessageTurn.content === submittedContent
          ? pendingMessageTurn.id
          : crypto.randomUUID();

      setPendingMessageTurn({
        id: clientTurnId,
        characterId: selectedCharacter.id,
        content: submittedContent,
      });

      try {
        const result = await postMessage(session.id, {
          characterId: selectedCharacter.id,
          content: submittedContent,
          clientTurnId,
        });
        applySessionUpdate(result.session);
        setCharacters((prev) => mergeById(prev, result.unlockedCharacters));
        setEvidence((prev) => mergeById(prev, result.unlockedEvidence));
        if (result.unlockedEvidence[0])
          setSelectedEvidenceId(result.unlockedEvidence[0].id);
        setPendingMessageTurn(null);
        setMessageDraft("");
        setNotice(
          result.systemEvents[0]
            ? { text: result.systemEvents[0], tone: "default" }
            : null,
        );
      } catch (error) {
        if (isTimeoutError(error)) {
          try {
            const bootstrap = await getInvestigation(session.id);
            const completedTurn = findCompletedTurn(
              bootstrap.session,
              clientTurnId,
            );

            if (completedTurn) {
              applyBootstrap(bootstrap);
              setNotice(
                completedTurn.metadata?.systemEvents?.[0]
                  ? {
                      text: completedTurn.metadata.systemEvents[0],
                      tone: "default",
                    }
                  : null,
              );
              return;
            }
          } catch {
            // Preserve the pending turn id so a retry does not create duplicates.
          }
        }

        setNotice({
          text: isTimeoutError(error)
            ? "La respuesta tardó más de lo esperado. Podés reintentar sin duplicar el turno."
            : error instanceof Error
              ? error.message
              : "No se pudo enviar el mensaje.",
          tone: "warning",
        });
      }
    });
  }

  function handleSubmitAccusation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      offline ||
      !selectedSuspect ||
      !session ||
      !rationaleDraft.trim() ||
      hasPendingRuntimeInterrupt
    ) {
      return;
    }
    startTransition(async () => {
      try {
        const result = await postAccusation(session.id, {
          suspectId: selectedSuspect.id,
          rationale: rationaleDraft.trim(),
        });
        applySessionUpdate(result.session);
        setCharacters((prev) => mergeById(prev, result.unlockedCharacters));
        setEvidence((prev) => mergeById(prev, result.unlockedEvidence));
        if (result.unlockedEvidence[0])
          setSelectedEvidenceId(result.unlockedEvidence[0].id);
        if (result.unlockedCharacters[0] && result.verdict !== "correct")
          setSelectedSuspectId(result.unlockedCharacters[0].id);
        setRationaleDraft("");
        setNotice({
          text: result.summary,
          tone: result.verdict === "correct" ? "success" : "warning",
        });
      } catch (error) {
        setNotice({
          text:
            error instanceof Error
              ? error.message
              : "No se pudo registrar la acusación.",
          tone: "warning",
        });
      }
    });
  }

  /* ==================================================================
     Render: Case Picker
     ================================================================== */

  if (phase === "pick-case") {
    return (
      <main className="case-picker">
        <div className="case-picker-center">
          <h1 className="case-picker-title">Detectives</h1>
          <p className="case-picker-subtitle">Elegí un caso para investigar</p>

          {offline && (
            <div
              className="alert"
              data-tone="warning"
              style={{ marginBottom: 28 }}
            >
              El servidor no está disponible. Levantá el backend para jugar.
            </div>
          )}

          {notice && (
            <div
              className="alert"
              data-tone={notice.tone}
              style={{ marginBottom: 28 }}
            >
              {notice.text}
            </div>
          )}

          {!offline && cases.length > 0 && (
            <div className="case-picker-grid">
              {cases.map((c) => (
                <button
                  className="case-card"
                  disabled={offline || isPending}
                  key={c.id}
                  onClick={() => handleSelectCase(c.id)}
                  type="button"
                >
                  <h2 className="case-card-title">{c.title}</h2>
                  <p className="case-card-premise">{c.premise}</p>
                  <span className="case-card-cta">
                    {isPending ? "Cargando…" : "Investigar →"}
                  </span>
                </button>
              ))}
            </div>
          )}

          {!offline && cases.length === 0 && (
            <div className="empty-state">No hay casos disponibles todavía.</div>
          )}
        </div>
      </main>
    );
  }

  /* ==================================================================
     Render: Loading
     ================================================================== */

  if (phase === "loading") {
    return (
      <main className="case-picker">
        <div className="case-picker-center">
          <p className="loading-text">Cargando investigación…</p>
        </div>
      </main>
    );
  }

  /* ==================================================================
     Render: Investigation Desk
     ================================================================== */

  if (!session || !activeCase) return null;

  return (
    <main className="app-shell">
      {/* Tutorial overlay (first visit) */}
      {showTutorial && (
        <div
          className="tutorial-overlay"
          role="dialog"
          aria-label="Introducción al juego"
        >
          <div className="tutorial-card">
            <h2 className="tutorial-heading">¿Cómo se juega?</h2>
            <div className="tutorial-body">
              <p>
                Sos un detective investigando un caso. Tu objetivo es descubrir
                quién es el culpable.
              </p>
              <ul className="tutorial-list">
                <li>
                  <strong>Conversá</strong> con los personajes desde la sección
                  de chats
                </li>
                <li>
                  <strong>Descubrí pistas</strong> — cada conversación puede
                  desbloquear nueva evidencia o contactos
                </li>
                <li>
                  <strong>Armá tu teoría</strong> y cuando estés listo, hacé tu
                  acusación
                </li>
              </ul>
            </div>
            <div className="tutorial-actions">
              <button
                className="button"
                onClick={() => setShowTutorial(false)}
                type="button"
              >
                Empezar a investigar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Desk header */}
      <header className="desk-header">
        <div className="desk-header-left">
          <button
            className="desk-back"
            onClick={() => setPhase("pick-case")}
            type="button"
            aria-label="Volver a casos"
          >
            ←
          </button>
          <div>
            <h1 className="desk-case-title">{activeCase.title}</h1>
            <p className="desk-case-premise">{activeCase.premise}</p>
          </div>
        </div>
        <div className="desk-header-right">
          {session && session.status !== "active" && (
            <span className="pill" data-tone={status?.tone}>
              {status?.tag}
            </span>
          )}
          <button
            className="button button-secondary button-sm"
            disabled={offline || isPending}
            onClick={handleNewSession}
            type="button"
          >
            {isPending ? "Cargando…" : "Nueva sesión"}
          </button>
        </div>
      </header>

      {/* Notice */}
      {notice && (
        <div
          className="alert"
          data-tone={notice.tone}
          style={{ marginBottom: 16 }}
        >
          {notice.text}
        </div>
      )}

      {/* Tabs */}
      <nav aria-label="Secciones" className="desk-tabs">
        {(Object.keys(tabMeta) as DeskTab[]).map((tab) => (
          <button
            className="desk-tab"
            data-active={activeTab === tab}
            key={tab}
            onClick={() => setActiveTab(tab)}
            type="button"
          >
            {tabMeta[tab]}
          </button>
        ))}
      </nav>

      {runtime && process.env.NEXT_PUBLIC_RUNTIME_LAB === "true" && (
        <section className="panel-block runtime-summary-strip">
          <div className="runtime-summary-copy">
            <span className="eyebrow">Runtime actual</span>
            <h3 className="section-title-sm">Resumen operativo</h3>
            <p className="runtime-debug-note">
              {runtime.lastSceneSummary ??
                "La sesión ya expone runtime persistido y puede inspeccionarse en una vista interna dedicada."}
            </p>
          </div>
          <div className="runtime-chip-list runtime-chip-list-padded">
            <span className="runtime-chip">fase {runtime.phase}</span>
            <span className="runtime-chip">escena {runtime.currentSceneId}</span>
            <span className="runtime-chip">turno {runtime.turn}</span>
            <span className="runtime-chip">
              foco {getCharacterLabel(runtime.activeCharacterId, characters)}
            </span>
            <span className="runtime-chip">
              {runtime.pendingInterrupt?.kind ?? "sin pausa"}
            </span>
          </div>
          <div className="runtime-summary-actions">
            <a
              className="button button-secondary button-sm"
              href={`/runtime/${session.id}`}
              rel="noreferrer"
              target="_blank"
            >
              Abrir Runtime Lab
            </a>
          </div>
        </section>
      )}

      {showRuntimeDebug && (
        <section className="panel-block runtime-debug-panel">
          <div className="runtime-debug-toolbar">
            <div>
              <span className="eyebrow">Runtime thread</span>
              <h3 className="section-title-sm">Vista interna del runtime</h3>
              <p className="runtime-debug-copy">
                Snapshot del thread persistido por LangGraph para inspeccionar
                escena activa, pausa pendiente y cadena reciente de checkpoints.
              </p>
            </div>
            <div className="runtime-debug-actions">
              <button
                className="button button-secondary button-sm"
                disabled={offline || isAuditPending}
                onClick={() => loadRuntimeAudit(session.id, runtimeAuditQuery)}
                type="button"
              >
                {isAuditPending ? "Cargando…" : "Refrescar snapshot"}
              </button>
              <button
                className="button button-secondary button-sm"
                disabled={
                  offline || isAuditPending || !selectedAuditCheckpointId
                }
                onClick={handleRuntimeSnapshotReset}
                type="button"
              >
                Volver al último
              </button>
              <button
                className="button button-secondary button-sm"
                disabled={offline || isAuditPending || !runtimeAudit}
                onClick={() =>
                  handleCreateRuntimeFork(
                    selectedAuditCheckpointId ??
                      runtimeAudit?.checkpointing.latestCheckpointId,
                  )
                }
                type="button"
              >
                Fork desde este corte
              </button>
            </div>
          </div>

          {runtimeAuditError && (
            <div className="alert" data-tone="warning">
              {runtimeAuditError}
            </div>
          )}

          {!runtimeAudit && !runtimeAuditError && (
            <div className="empty-state">
              {isAuditPending
                ? "Cargando runtime audit…"
                : "Abrí este panel para cargar el snapshot actual del thread."}
            </div>
          )}

          {runtimeAudit && (
            <>
              <div className="runtime-debug-control-grid">
                <article className="detail-card">
                  <span className="detail-label">Namespaces</span>
                  <div className="runtime-chip-list runtime-chip-list-padded">
                    {runtimeNamespaceCatalog.map((namespace) => (
                      <button
                        className="runtime-chip runtime-chip-button"
                        data-active={
                          currentRuntimeAuditNamespace ===
                          namespace.checkpointNs
                        }
                        disabled={offline || isAuditPending}
                        key={namespace.checkpointNs || "root"}
                        onClick={() =>
                          handleRuntimeNamespaceSelect(namespace.checkpointNs)
                        }
                        type="button"
                      >
                        {getRuntimeNamespaceChipLabel(namespace)}
                      </button>
                    ))}
                  </div>
                  <div className="runtime-debug-list">
                    <div className="runtime-debug-row">
                      <strong>activo</strong>
                      <span>
                        {getRuntimeNamespaceLabel(currentRuntimeAuditNamespace)}
                      </span>
                    </div>
                    <div className="runtime-debug-row">
                      <strong>profundidad</strong>
                      <span>{currentRuntimeNamespaceInfo?.depth ?? 0}</span>
                    </div>
                    <div className="runtime-debug-row">
                      <strong>checkpoints</strong>
                      <span>
                        {currentRuntimeNamespaceInfo?.checkpointCount ??
                          runtimeAudit.checkpointing.checkpointCount}
                      </span>
                    </div>
                  </div>
                  <p className="runtime-debug-note">
                    {describeRuntimeNamespace(currentRuntimeNamespaceInfo)}
                  </p>
                </article>

                <article className="detail-card">
                  <span className="detail-label">Filtros internos</span>
                  <div className="runtime-debug-filter-grid">
                    <label className="runtime-debug-field">
                      <span className="field-label">source</span>
                      <select
                        className="select"
                        disabled={offline || isAuditPending}
                        onChange={(event) =>
                          handleRuntimeFilterSourceChange(event.target.value)
                        }
                        value={runtimeAuditQuery.source ?? ""}
                      >
                        <option value="">todos</option>
                        <option value="input">input</option>
                        <option value="loop">loop</option>
                        <option value="update">update</option>
                        <option value="fork">fork</option>
                      </select>
                    </label>

                    <label className="runtime-debug-field">
                      <span className="field-label">step</span>
                      <input
                        className="field"
                        disabled={offline || isAuditPending}
                        inputMode="numeric"
                        min={0}
                        onChange={(event) =>
                          setRuntimeAuditStepDraft(event.target.value)
                        }
                        placeholder="todos"
                        value={runtimeAuditStepDraft}
                      />
                    </label>
                  </div>

                  <div className="runtime-debug-actions runtime-debug-actions-inline">
                    <button
                      className="button button-secondary button-sm"
                      disabled={offline || isAuditPending}
                      onClick={handleApplyRuntimeFilters}
                      type="button"
                    >
                      Aplicar filtros
                    </button>
                    <button
                      className="button button-secondary button-sm"
                      disabled={offline || isAuditPending}
                      onClick={handleClearRuntimeFilters}
                      type="button"
                    >
                      Limpiar
                    </button>
                  </div>
                </article>

                <article className="detail-card">
                  <span className="detail-label">Snapshot inspeccionado</span>
                  <div className="runtime-debug-list">
                    <div className="runtime-debug-row">
                      <strong>modo</strong>
                      <span>
                        {selectedAuditSnapshot
                          ? "checkpoint fijo"
                          : "último snapshot"}
                      </span>
                    </div>
                    <div className="runtime-debug-row">
                      <strong>checkpoint</strong>
                      <span>
                        {selectedAuditCheckpointId ??
                          runtimeAudit.checkpointing.latestCheckpointId ??
                          "sin datos"}
                      </span>
                    </div>
                    <div className="runtime-debug-row">
                      <strong>namespace</strong>
                      <span>
                        {getRuntimeNamespaceLabel(currentRuntimeAuditNamespace)}
                      </span>
                    </div>
                    <div className="runtime-debug-row">
                      <strong>tasks</strong>
                      <span>{selectedAuditSnapshot?.tasks.length ?? 0}</span>
                    </div>
                  </div>
                  <p className="runtime-debug-note">
                    {selectedAuditSnapshot
                      ? "Estás viendo un snapshot histórico congelado dentro del namespace actual."
                      : "Estás viendo el último estado sincronizado del namespace activo."}
                  </p>
                </article>

                <article className="detail-card">
                  <span className="detail-label">Comparación</span>
                  {selectedAuditCheckpointId ? (
                    <>
                      <div className="runtime-debug-filter-grid">
                        <label className="runtime-debug-field">
                          <span className="field-label">contra namespace</span>
                          <select
                            className="select"
                            disabled={offline || isAuditPending}
                            onChange={(event) =>
                              setRuntimeCompareNamespaceDraft(
                                event.target.value,
                              )
                            }
                            value={runtimeCompareNamespaceDraft}
                          >
                            {runtimeNamespaceCatalog.map((namespace) => (
                              <option
                                key={namespace.checkpointNs || "root"}
                                value={namespace.checkpointNs}
                              >
                                {getRuntimeNamespaceLabel(
                                  namespace.checkpointNs,
                                )}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                      <div className="runtime-debug-actions runtime-debug-actions-inline">
                        <button
                          className="button button-secondary button-sm"
                          disabled={offline || isAuditPending}
                          onClick={handleLoadRuntimeComparison}
                          type="button"
                        >
                          Comparar
                        </button>
                        <button
                          className="button button-secondary button-sm"
                          disabled={
                            offline || isAuditPending || !runtimeComparison
                          }
                          onClick={handleClearRuntimeComparison}
                          type="button"
                        >
                          Limpiar comparación
                        </button>
                      </div>
                      <p className="runtime-debug-note">
                        {runtimeComparison
                          ? `Comparando ${runtimeComparison.selectedCheckpointId} contra ${runtimeComparison.compareToCheckpointId} en ${getRuntimeNamespaceLabel(runtimeComparison.compareToCheckpointNs)}.`
                          : "Elegí un namespace de referencia para comparar este checkpoint contra otro head interno."}
                      </p>
                    </>
                  ) : (
                    <p className="runtime-debug-note">
                      Seleccioná un checkpoint para habilitar la comparación
                      entre snapshots.
                    </p>
                  )}
                </article>
              </div>

              {runtimeReplay && (
                <article className="detail-card runtime-replay-card">
                  <div className="runtime-replay-summary">
                    <div>
                      <span className="detail-label">Replay guiado</span>
                      <h4 className="section-title-sm">
                        Paso {runtimeReplayStep} de{" "}
                        {runtimeReplay.totalCheckpoints}
                      </h4>
                    </div>
                    <div className="runtime-chip-list runtime-chip-list-compact">
                      <span className="runtime-chip">
                        inicio {runtimeReplay.startCheckpointId}
                      </span>
                      <span className="runtime-chip">
                        actual {runtimeReplay.currentCheckpointId}
                      </span>
                      <span className="runtime-chip">
                        head {runtimeReplay.latestCheckpointId}
                      </span>
                    </div>
                  </div>

                  <p className="runtime-debug-note">
                    Este fork queda aislado del thread canónico. Recorre la
                    cadena de checkpoints en orden cronológico para inspeccionar
                    cómo evoluciona el runtime dentro de la rama interna.
                  </p>

                  <label className="runtime-replay-toggle">
                    <input
                      checked={runtimeReplayAutoCompare}
                      onChange={(event) =>
                        setRuntimeReplayAutoCompare(event.target.checked)
                      }
                      type="checkbox"
                    />
                    <span>
                      Comparar automáticamente contra el paso previo del fork.
                    </span>
                  </label>

                  <div className="runtime-debug-actions runtime-debug-actions-inline">
                    <button
                      className="button button-secondary button-sm"
                      disabled={
                        offline ||
                        isAuditPending ||
                        runtimeReplay.currentIndex === 0
                      }
                      onClick={() => handleRuntimeReplayJump(0)}
                      type="button"
                    >
                      Ir al inicio
                    </button>
                    <button
                      className="button button-secondary button-sm"
                      disabled={
                        offline ||
                        isAuditPending ||
                        runtimeReplay.currentIndex === 0
                      }
                      onClick={() =>
                        handleRuntimeReplayJump(runtimeReplay.currentIndex - 1)
                      }
                      type="button"
                    >
                      Paso previo
                    </button>
                    <button
                      className="button button-secondary button-sm"
                      disabled={
                        offline ||
                        isAuditPending ||
                        runtimeReplay.currentIndex >=
                          runtimeReplay.totalCheckpoints - 1
                      }
                      onClick={() =>
                        handleRuntimeReplayJump(runtimeReplay.currentIndex + 1)
                      }
                      type="button"
                    >
                      Paso siguiente
                    </button>
                    <button
                      className="button button-secondary button-sm"
                      disabled={
                        offline ||
                        isAuditPending ||
                        runtimeReplay.currentIndex >=
                          runtimeReplay.totalCheckpoints - 1
                      }
                      onClick={() =>
                        handleRuntimeReplayJump(
                          runtimeReplay.totalCheckpoints - 1,
                        )
                      }
                      type="button"
                    >
                      Ir al fin
                    </button>
                  </div>

                  <p className="runtime-debug-note">
                    {runtimeReplayAutoCompare
                      ? runtimeReplay.currentIndex > 0
                        ? "El diff visible abajo usa como referencia el checkpoint inmediatamente anterior del fork."
                        : "El primer paso del replay no tiene referencia previa dentro del fork."
                      : "La navegación mantiene el replay, pero no fuerza comparación automática."}
                  </p>
                </article>
              )}

              <div className="runtime-debug-grid">
                <article className="detail-card">
                  <span className="detail-label">Checkpointer</span>
                  <div className="runtime-debug-list">
                    <div className="runtime-debug-row">
                      <strong>backend</strong>
                      <span>{runtimeAudit.checkpointing.backend}</span>
                    </div>
                    <div className="runtime-debug-row">
                      <strong>thread</strong>
                      <span>{runtimeAudit.checkpointing.threadId}</span>
                    </div>
                    <div className="runtime-debug-row">
                      <strong>namespace</strong>
                      <span>
                        {getRuntimeNamespaceLabel(
                          runtimeAudit.checkpointing.checkpointNs,
                        )}
                      </span>
                    </div>
                    <div className="runtime-debug-row">
                      <strong>checkpoints</strong>
                      <span>
                        {runtimeAudit.checkpointing.returnedCheckpointCount}/
                        {runtimeAudit.checkpointing.checkpointCount}
                      </span>
                    </div>
                    <div className="runtime-debug-row">
                      <strong>último</strong>
                      <span>
                        {runtimeAudit.checkpointing.latestCheckpointId ??
                          "sin datos"}
                      </span>
                    </div>
                    {runtimeAudit.checkpointing.selectedCheckpointId && (
                      <div className="runtime-debug-row">
                        <strong>seleccionado</strong>
                        <span>
                          {runtimeAudit.checkpointing.selectedCheckpointId}
                        </span>
                      </div>
                    )}
                  </div>
                  {runtimeAudit.checkpointing.truncated && (
                    <p className="runtime-debug-note">
                      La API devolvió una ventana parcial de checkpoints para
                      este thread.
                    </p>
                  )}
                </article>

                <article className="detail-card">
                  <span className="detail-label">Escena actual</span>
                  <div className="runtime-debug-list">
                    <div className="runtime-debug-row">
                      <strong>fase</strong>
                      <span>{auditedRuntime?.phase ?? "sin runtime"}</span>
                    </div>
                    <div className="runtime-debug-row">
                      <strong>escena</strong>
                      <span>
                        {auditedRuntime?.currentSceneId ?? "sin runtime"}
                      </span>
                    </div>
                    <div className="runtime-debug-row">
                      <strong>turno</strong>
                      <span>{auditedRuntime?.turn ?? 0}</span>
                    </div>
                    <div className="runtime-debug-row">
                      <strong>foco</strong>
                      <span>
                        {getCharacterLabel(
                          auditedRuntime?.activeCharacterId,
                          characters,
                        )}
                      </span>
                    </div>
                  </div>
                  <p className="runtime-debug-note">
                    {auditedRuntime?.lastSceneSummary ??
                      "Sin resumen corto de escena."}
                  </p>
                </article>

                <article className="detail-card">
                  <span className="detail-label">Interrupcion</span>
                  <div className="runtime-debug-list">
                    <div className="runtime-debug-row">
                      <strong>estado</strong>
                      <span>
                        {auditedRuntime?.pendingInterrupt?.kind ?? "sin pausa"}
                      </span>
                    </div>
                    <div className="runtime-debug-row">
                      <strong>opciones</strong>
                      <span>{visibleRuntimeInterruptItems.length}</span>
                    </div>
                    <div className="runtime-debug-row">
                      <strong>journal</strong>
                      <span>
                        {auditedRuntime?.journal.length ?? 0} entradas
                      </span>
                    </div>
                  </div>
                  {visibleRuntimeInterruptItems.length > 0 ? (
                    <div className="runtime-chip-list">
                      {visibleRuntimeInterruptItems.map((item) => (
                        <span className="runtime-chip" key={item.key}>
                          {item.label}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="runtime-debug-note">
                      No hay decisiones visibles en este corte.
                    </p>
                  )}
                </article>

                <article className="detail-card">
                  <span className="detail-label">Journal</span>
                  {auditedRuntime?.journal.length ? (
                    <div className="runtime-debug-list">
                      {[...auditedRuntime.journal]
                        .reverse()
                        .map((entry, index) => (
                          <div
                            className="runtime-debug-row"
                            key={`journal-${index}`}
                          >
                            <span>{String(index + 1).padStart(2, "0")}</span>
                            <span>{entry}</span>
                          </div>
                        ))}
                    </div>
                  ) : (
                    <p className="runtime-debug-note">
                      Sin entradas de journal en el runtime.
                    </p>
                  )}
                </article>

                <article className="detail-card">
                  <span className="detail-label">Estado social</span>
                  <div className="runtime-debug-metrics">
                    <div>
                      <strong>trust</strong>
                      {trustEntries.length > 0 ? (
                        <div className="runtime-debug-metric-list">
                          {trustEntries.map(([characterId, score]) => (
                            <div
                              className="runtime-debug-row"
                              key={`trust-${characterId}`}
                            >
                              <span>
                                {getCharacterLabel(characterId, characters)}
                              </span>
                              <span>{score}</span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="runtime-debug-note">
                          Sin cambios de trust.
                        </p>
                      )}
                    </div>
                    <div>
                      <strong>suspicion</strong>
                      {suspicionEntries.length > 0 ? (
                        <div className="runtime-debug-metric-list">
                          {suspicionEntries.map(([characterId, score]) => (
                            <div
                              className="runtime-debug-row"
                              key={`suspicion-${characterId}`}
                            >
                              <span>
                                {getCharacterLabel(characterId, characters)}
                              </span>
                              <span>{score}</span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="runtime-debug-note">
                          Sin cambios de suspicion.
                        </p>
                      )}
                    </div>
                  </div>
                </article>
              </div>

              {runtimeComparison && (
                <div className="runtime-debug-grid">
                  <article className="detail-card">
                    <span className="detail-label">Resumen de comparación</span>
                    <div className="runtime-debug-list">
                      <div className="runtime-debug-row">
                        <strong>seleccionado</strong>
                        <span>{runtimeComparison.selectedCheckpointId}</span>
                      </div>
                      <div className="runtime-debug-row">
                        <strong>comparado</strong>
                        <span>
                          {runtimeComparison.compareToCheckpointId} ·{" "}
                          {getRuntimeNamespaceLabel(
                            runtimeComparison.compareToCheckpointNs,
                          )}
                        </span>
                      </div>
                      <div className="runtime-debug-row">
                        <strong>turno</strong>
                        <span>
                          {runtimeComparison.summary.selectedTurn ?? "sin dato"}{" "}
                          /{" "}
                          {runtimeComparison.summary.compareToTurn ??
                            "sin dato"}{" "}
                          · delta{" "}
                          {runtimeComparison.summary.turnDelta !== undefined
                            ? formatSignedDelta(
                                runtimeComparison.summary.turnDelta,
                              )
                            : "sin dato"}
                        </span>
                      </div>
                      <div className="runtime-debug-row">
                        <strong>mensajes</strong>
                        <span>
                          {runtimeComparison.summary.selectedMessageCount} /{" "}
                          {runtimeComparison.summary.compareToMessageCount} ·
                          delta{" "}
                          {formatSignedDelta(
                            runtimeComparison.summary.messageDelta,
                          )}
                        </span>
                      </div>
                      <div className="runtime-debug-row">
                        <strong>cambios escalares</strong>
                        <span>
                          {runtimeComparison.summary.fieldChangeCount}
                        </span>
                      </div>
                      <div className="runtime-debug-row">
                        <strong>cambios de coleccion</strong>
                        <span>
                          {runtimeComparison.summary.collectionChangeCount}
                        </span>
                      </div>
                    </div>
                    {runtimeComparison.summary.fieldChangeCount === 0 &&
                    runtimeComparison.summary.collectionChangeCount === 0 ? (
                      <p className="runtime-debug-note">
                        No hay drift visible entre ambos snapshots.
                      </p>
                    ) : (
                      <p className="runtime-debug-note">
                        El diff esta orientado a runtime, session y señales
                        operativas del snapshot.
                      </p>
                    )}
                  </article>

                  <article className="detail-card">
                    <span className="detail-label">Cambios escalares</span>
                    {runtimeComparison.fieldChanges.length > 0 ? (
                      <div className="runtime-debug-list">
                        {runtimeComparison.fieldChanges.map((change) => (
                          <div className="runtime-debug-row" key={change.path}>
                            <span>{change.path}</span>
                            <span>
                              {formatRuntimeComparisonValue(
                                change.selectedValue,
                              )}{" "}
                              {"<->"}{" "}
                              {formatRuntimeComparisonValue(
                                change.compareToValue,
                              )}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="runtime-debug-note">
                        Sin cambios escalares entre snapshots.
                      </p>
                    )}
                  </article>

                  <article className="detail-card">
                    <span className="detail-label">Cambios de coleccion</span>
                    {runtimeComparison.collectionChanges.length > 0 ? (
                      <div className="runtime-debug-list">
                        {runtimeComparison.collectionChanges.map((change) => (
                          <div key={change.path}>
                            <div className="runtime-debug-row">
                              <strong>{change.path}</strong>
                              <span>
                                selected {change.selectedOnly.length} · compare{" "}
                                {change.compareToOnly.length}
                              </span>
                            </div>
                            <pre className="runtime-debug-code">
                              {stringifyDebugValue(change)}
                            </pre>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="runtime-debug-note">
                        Sin cambios de coleccion entre snapshots.
                      </p>
                    )}
                  </article>
                </div>
              )}

              <div className="runtime-checkpoint-list">
                {runtimeAudit.checkpoints.length === 0 && (
                  <div className="empty-state">
                    Este thread todavía no expone checkpoints para la ventana
                    actual de auditoría.
                  </div>
                )}
                {runtimeAudit.checkpoints.map((checkpoint) => (
                  <details
                    className="runtime-checkpoint"
                    data-selected={
                      selectedAuditCheckpointId === checkpoint.checkpointId
                    }
                    key={checkpoint.checkpointId}
                  >
                    <summary className="runtime-checkpoint-summary">
                      <div className="runtime-checkpoint-title">
                        <strong>{checkpoint.checkpointId}</strong>
                        <p>
                          {formatDateTime(checkpoint.createdAt)}
                          {checkpoint.parentCheckpointId
                            ? ` · parent ${checkpoint.parentCheckpointId}`
                            : ""}
                        </p>
                      </div>
                      <div className="runtime-chip-list runtime-chip-list-compact">
                        <span className="runtime-chip">
                          {checkpoint.source ?? "source?"}
                        </span>
                        {typeof checkpoint.step === "number" && (
                          <span className="runtime-chip">
                            step {checkpoint.step}
                          </span>
                        )}
                        <span className="runtime-chip">
                          writes {checkpoint.pendingWrites.length}
                        </span>
                      </div>
                    </summary>
                    <div className="runtime-checkpoint-body">
                      <div className="runtime-debug-actions runtime-debug-actions-inline">
                        <button
                          className="button button-secondary button-sm"
                          disabled={offline || isAuditPending}
                          onClick={() =>
                            handleRuntimeCheckpointSelect(
                              checkpoint.checkpointId,
                            )
                          }
                          type="button"
                        >
                          Ver snapshot
                        </button>
                        <button
                          className="button button-secondary button-sm"
                          disabled={offline || isAuditPending}
                          onClick={() =>
                            handleCreateRuntimeFork(checkpoint.checkpointId)
                          }
                          type="button"
                        >
                          Fork desde aca
                        </button>
                      </div>
                      <div className="runtime-debug-grid runtime-debug-grid-compact">
                        <article className="detail-card">
                          <span className="detail-label">Metadata</span>
                          <pre className="runtime-debug-code">
                            {stringifyDebugValue(checkpoint.metadata)}
                          </pre>
                        </article>
                        <article className="detail-card">
                          <span className="detail-label">Channel Values</span>
                          <pre className="runtime-debug-code">
                            {stringifyDebugValue(checkpoint.channelValues)}
                          </pre>
                        </article>
                        <article className="detail-card">
                          <span className="detail-label">Versions</span>
                          <pre className="runtime-debug-code">
                            {stringifyDebugValue({
                              channelVersions: checkpoint.channelVersions,
                              versionsSeen: checkpoint.versionsSeen,
                            })}
                          </pre>
                        </article>
                        <article className="detail-card">
                          <span className="detail-label">Pending Writes</span>
                          <pre className="runtime-debug-code">
                            {stringifyDebugValue(checkpoint.pendingWrites)}
                          </pre>
                        </article>
                      </div>
                    </div>
                  </details>
                ))}
              </div>
            </>
          )}
        </section>
      )}

      {/* Tab content */}
      <section className="stage-panel">
        {/* ---- Chats ---- */}
        {activeTab === "chats" && (
          <div className="stage-grid stage-grid-chat">
            <aside className="panel-block">
              <div className="selector-stack">
                {unlockedCharacters.map((character) => {
                  const latest = getLatestThreadMessage(
                    session.messages,
                    character.id,
                  );
                  return (
                    <button
                      className="selector-card selector-card-compact"
                      data-active={selectedThreadId === character.id}
                      key={character.id}
                      onClick={() => setSelectedThreadId(character.id)}
                      type="button"
                    >
                      {character.avatarUrl ? (
                        <img
                          className="avatar avatar-md"
                          src={character.avatarUrl}
                          alt={character.name}
                        />
                      ) : (
                        <span className="avatar avatar-md avatar-fallback">
                          {characterInitials(character.name)}
                        </span>
                      )}
                      <span className="selector-copy">
                        <strong>{character.name}</strong>
                        <span>{character.role}</span>
                        {latest && <small>{truncate(latest.content)}</small>}
                      </span>
                      <span
                        className={`selector-tag${latest ? "" : " selector-tag-new"}`}
                      >
                        {latest ? formatTime(latest.createdAt) : "nuevo"}
                      </span>
                    </button>
                  );
                })}
                {unlockedCharacters.length === 0 && (
                  <div className="empty-state">
                    Todavía no hay contactos disponibles.
                  </div>
                )}
              </div>

              {runtime && (
                <article className="panel-block" style={{ marginTop: 16 }}>
                  <h3 className="section-title-sm">Cuaderno de notas</h3>
                  {runtimeJournal.length > 0 ? (
                    <div
                      className="timeline timeline-journal"
                      style={{ marginTop: 12 }}
                    >
                      {runtimeJournal.map((entry, index) => (
                        <article
                          className="timeline-item timeline-item-plain"
                          key={`journal-entry-${index}`}
                        >
                          <p>{entry}</p>
                        </article>
                      ))}
                    </div>
                  ) : (
                    <p style={{ marginTop: 12 }}>
                      Aún no hay notas en el cuaderno.
                    </p>
                  )}
                </article>
              )}
            </aside>

            <section className="panel-block panel-block-large">
              {selectedCharacter ? (
                <>
                  <div className="chat-character-header">
                    <h3>{selectedCharacter.name}</h3>
                    <span className="pill">{selectedCharacter.role}</span>
                  </div>

                  {threadMessages.length > 0 ? (
                    <div className="chat-log">
                      {threadMessages.map((msg) => (
                        <div
                          className="chat-row"
                          data-author={msg.author}
                          key={msg.id}
                        >
                          {msg.author === "character" &&
                            selectedCharacter &&
                            (selectedCharacter.avatarUrl ? (
                              <img
                                className="avatar avatar-sm bubble-avatar"
                                src={selectedCharacter.avatarUrl}
                                alt={selectedCharacter.name}
                              />
                            ) : (
                              <span className="avatar avatar-sm avatar-fallback bubble-avatar">
                                {characterInitials(selectedCharacter.name)}
                              </span>
                            ))}
                          <article className="bubble" data-author={msg.author}>
                            {msg.author !== "player" && (
                              <span className="bubble-name">
                                {labelForMessage(msg, characters)}
                              </span>
                            )}
                            <div className="bubble-body">{msg.content}</div>
                            <span className="bubble-time">
                              {formatTime(msg.createdAt)}
                            </span>
                          </article>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="empty-state">
                      Todavía no hablaste con {selectedCharacter.name}. Empezá
                      con una pregunta.
                    </div>
                  )}

                  <form className="chat-input-bar" onSubmit={handleSendMessage}>
                    <textarea
                      className="chat-input"
                      disabled={
                        offline || isPending || hasPendingRuntimeInterrupt
                      }
                      onChange={(e) => {
                        const nextDraft = e.target.value;

                        setMessageDraft(nextDraft);
                        if (
                          pendingMessageTurn &&
                          nextDraft.trim() !== pendingMessageTurn.content
                        ) {
                          setPendingMessageTurn(null);
                        }
                      }}
                      placeholder={`Preguntale algo a ${selectedCharacter.name}…`}
                      rows={2}
                      value={messageDraft}
                    />
                    <button
                      className="button chat-send-button"
                      disabled={
                        offline ||
                        isPending ||
                        !messageDraft.trim() ||
                        hasPendingRuntimeInterrupt
                      }
                      type="submit"
                    >
                      {isPending ? "…" : "Enviar"}
                    </button>
                  </form>
                </>
              ) : (
                <div className="empty-state">
                  Seleccioná un contacto para empezar a chatear.
                </div>
              )}
            </section>
          </div>
        )}

        {/* ---- Pistas ---- */}
        {activeTab === "pistas" && (
          <div className="stage-grid stage-grid-chat">
            <aside className="panel-block">
              <h3 className="section-title-sm">Evidencia</h3>
              {unlockedEvidence.length > 0 ? (
                <div className="selector-stack">
                  {unlockedEvidence.map((item) => (
                    <button
                      className="selector-card selector-card-compact"
                      data-active={selectedEvidenceItem?.id === item.id}
                      key={item.id}
                      onClick={() => setSelectedEvidenceId(item.id)}
                      type="button"
                    >
                      <span className="selector-copy">
                        <strong>{item.title}</strong>
                        <span>
                          {evidenceKindLabel[item.kind]} · {item.location}
                        </span>
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="empty-state">
                  Todavía no hay pistas desbloqueadas.
                </div>
              )}
            </aside>

            <div className="stage-stack">
              {selectedEvidenceItem ? (
                <article className="detail-card">
                  <div className="detail-header">
                    <div>
                      <span className="eyebrow">
                        {evidenceKindLabel[selectedEvidenceItem.kind]}
                      </span>
                      <h3>{selectedEvidenceItem.title}</h3>
                    </div>
                  </div>
                  <div className="detail-grid">
                    <div>
                      <span className="detail-label">Descripción</span>
                      <p>{selectedEvidenceItem.description}</p>
                    </div>
                  </div>
                  {selectedEvidenceItem.content?.body && (
                    <div className="evidence-content-sheet">
                      <span className="detail-label">
                        {selectedEvidenceItem.content.format === "transcript"
                          ? "Transcripcion"
                          : selectedEvidenceItem.content.format ===
                              "technical_report"
                            ? "Informe tecnico"
                            : "Documento"}
                      </span>
                      <p>{selectedEvidenceItem.content.body}</p>
                    </div>
                  )}
                  <div className="evidence-media-section">
                    <div className="evidence-media-header">
                      {selectedEvidenceAssetUrl && (
                        <div className="evidence-media-actions">
                          <a
                            className="button button-secondary button-sm"
                            href={selectedEvidenceAssetUrl}
                            rel="noreferrer"
                            target="_blank"
                          >
                            Abrir archivo
                          </a>
                          <a
                            className="button button-secondary button-sm"
                            download={selectedEvidenceAsset?.fileName}
                            href={selectedEvidenceAssetUrl}
                          >
                            Descargar
                          </a>
                        </div>
                      )}
                    </div>

                    {selectedEvidenceAssetUrl && selectedEvidenceAsset ? (
                      selectedEvidenceItem.kind === "image" ? (
                        <div className="evidence-preview-frame">
                          <img
                            alt={`Evidencia ${selectedEvidenceItem.title}`}
                            className="evidence-preview-image"
                            decoding="async"
                            loading="lazy"
                            src={selectedEvidenceAssetUrl}
                          />
                        </div>
                      ) : selectedEvidenceItem.kind === "audio" ? (
                        <div className="evidence-preview-frame evidence-preview-frame-compact">
                          <audio
                            className="evidence-preview-audio"
                            controls
                            preload="metadata"
                            src={selectedEvidenceAssetUrl}
                          >
                            Tu navegador no puede reproducir este audio.
                          </audio>
                        </div>
                      ) : selectedEvidenceItem.kind === "video" ? (
                        <div className="evidence-preview-frame">
                          <video
                            className="evidence-preview-video"
                            controls
                            preload="metadata"
                            src={selectedEvidenceAssetUrl}
                          >
                            Tu navegador no puede reproducir este video.
                          </video>
                        </div>
                      ) : supportsInlineDocumentPreview(
                          selectedEvidenceAsset.mediaType,
                        ) ? (
                        <div className="evidence-preview-frame evidence-preview-frame-document">
                          <iframe
                            className="evidence-preview-document"
                            src={selectedEvidenceAssetUrl}
                            title={`Archivo ${selectedEvidenceItem.title}`}
                          />
                        </div>
                      ) : (
                        <div className="empty-state">
                          Este archivo no tiene preview embebido. Podés abrirlo
                          en una pestaña nueva.
                        </div>
                      )
                    ) : !selectedEvidenceItem.content?.body ? (
                      <div className="empty-state">
                        {selectedEvidenceMediaMessage}
                      </div>
                    ) : (
                      <></>
                    )}
                  </div>
                </article>
              ) : (
                <div className="empty-state">
                  Seleccioná una pista para ver el detalle.
                </div>
              )}
            </div>
          </div>
        )}

        {/* ---- Acusación ---- */}
        {activeTab === "acusacion" && (
          <div className="stage-grid stage-grid-chat">
            <aside className="panel-block">
              <h3 className="section-title-sm">Sospechosos</h3>
              {availableSuspects.length > 0 ? (
                <div className="selector-stack">
                  {availableSuspects.map((character) => (
                    <button
                      className="selector-card selector-card-compact"
                      data-active={selectedSuspectId === character.id}
                      key={character.id}
                      onClick={() => setSelectedSuspectId(character.id)}
                      type="button"
                    >
                      <span className="selector-copy">
                        <strong>{character.name}</strong>
                        <span>{character.role}</span>
                      </span>
                      <span className="selector-tag">
                        {selectedSuspectId === character.id
                          ? "seleccionado"
                          : "elegir"}
                      </span>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="empty-state">
                  Todavía no hay sospechosos visibles.
                </div>
              )}
            </aside>

            <div className="stage-stack">
              {selectedSuspect && (
                <article className="detail-card">
                  <div className="detail-header">
                    <div>
                      <span className="eyebrow">Sospechoso</span>
                      <h3>{selectedSuspect.name}</h3>
                    </div>
                    <span className="pill">{selectedSuspect.role}</span>
                  </div>
                  <p>
                    Resumí los hechos que sostienen tu teoría: acceso, tiempo,
                    evidencia, contradicciones.
                  </p>
                </article>
              )}

              <article className="panel-block">
                <h3 className="section-title-sm">Tu acusación</h3>
                <form className="form-stack" onSubmit={handleSubmitAccusation}>
                  <textarea
                    className="textarea"
                    disabled={
                      offline ||
                      isPending ||
                      !selectedSuspect ||
                      hasPendingRuntimeInterrupt
                    }
                    onChange={(e) => setRationaleDraft(e.target.value)}
                    placeholder="Explicá por qué creés que esta persona es culpable…"
                    value={rationaleDraft}
                  />
                  <button
                    className="button"
                    disabled={
                      offline ||
                      isPending ||
                      !selectedSuspect ||
                      !rationaleDraft.trim() ||
                      hasPendingRuntimeInterrupt
                    }
                    type="submit"
                  >
                    {isPending
                      ? "Procesando…"
                      : `Acusar a ${selectedSuspect?.name ?? "…"}`}
                  </button>
                </form>
              </article>

              {session.lastOutcome && (
                <article className="detail-card">
                  <div className="detail-header">
                    <div>
                      <span className="eyebrow">Último veredicto</span>
                      <h3>{status?.label}</h3>
                    </div>
                  </div>
                  <p>{session.lastOutcome}</p>
                </article>
              )}
            </div>
          </div>
        )}
      </section>
    </main>
  );
}
