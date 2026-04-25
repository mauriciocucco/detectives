"use client";

import { useEffect, useState, useTransition } from "react";
import type {
  CharacterSummary,
  InvestigationRuntimeAudit,
  InvestigationSession,
} from "@detectives/contracts";
import {
  createRuntimeFork,
  getInvestigationRuntimeAudit,
  pruneRuntimeForks,
  type RuntimeAuditQuery,
} from "../lib/api";

type RuntimeAuditWorkbenchProps = {
  sessionId: string;
  characters: CharacterSummary[];
  runtime: InvestigationSession["runtime"];
};

type NoticeTone = "default" | "success" | "warning";
type NoticeState = { text: string; tone: NoticeTone };
type RuntimeAuditSource = NonNullable<RuntimeAuditQuery["source"]>;

const DEFAULT_RUNTIME_AUDIT_LIMIT = 25;
const DEFAULT_CASE_HISTORY_LIMIT = 8;
const DEFAULT_RUNTIME_AUDIT_QUERY: RuntimeAuditQuery = {
  checkpointNs: "",
  limit: DEFAULT_RUNTIME_AUDIT_LIMIT,
  includeCaseTelemetry: true,
  caseHistoryLimit: DEFAULT_CASE_HISTORY_LIMIT,
};

function formatDateTime(value: string) {
  return new Date(value).toLocaleString("es-AR", {
    dateStyle: "short",
    timeStyle: "medium",
  });
}

function truncate(value: string, max = 80) {
  return value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}...`;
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

function describeWorkerRoute(
  run: InvestigationRuntimeAudit["workerTelemetry"]["recentRuns"][number],
) {
  if (run.workerCallCount > 0) {
    return `${run.workerCallCount} llamada${run.workerCallCount === 1 ? "" : "s"} al worker`;
  }

  if (run.workerSkipped) {
    return "worker salteado";
  }

  if (run.workerSelected) {
    return "worker seleccionado";
  }

  return "sin worker";
}

function describeWorkerStrategy(
  decision: InvestigationRuntimeAudit["workerTelemetry"]["recommendedStrategy"],
) {
  if (decision === "explore_multi_step") {
    return "explorar multi-step";
  }

  if (decision === "gather_more_data") {
    return "juntar mas datos";
  }

  return "mantener single-step";
}

function describeWorkerStrategyConfidence(
  confidence: InvestigationRuntimeAudit["workerTelemetry"]["recommendedStrategyConfidence"],
) {
  if (confidence === "high") {
    return "alta";
  }

  if (confidence === "medium") {
    return "media";
  }

  return "baja";
}

function formatWorkerRate(value: number) {
  return `${Math.round(value * 100)}%`;
}

function formatWorkerAverage(value: number) {
  return Number.isInteger(value) ? `${value}` : value.toFixed(2);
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

  if (query.includeCaseTelemetry) {
    normalized.includeCaseTelemetry = true;
  }

  if (
    typeof query.caseHistoryLimit === "number" &&
    Number.isFinite(query.caseHistoryLimit)
  ) {
    normalized.caseHistoryLimit = Math.max(
      1,
      Math.min(query.caseHistoryLimit, 25),
    );
  }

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
    return `Namespace canonico del thread con ${namespace.checkpointCount} checkpoints auditables.`;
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
  includeCaseTelemetry: boolean,
  caseHistoryLimit: number | undefined,
): RuntimeAuditQuery {
  const query: RuntimeAuditQuery = {
    checkpointNs: replay.checkpointNs,
    limit,
    ...(includeCaseTelemetry ? { includeCaseTelemetry: true } : {}),
    ...(typeof caseHistoryLimit === "number" ? { caseHistoryLimit } : {}),
    ...(checkpointId ? { checkpointId } : {}),
  };

  if (compareToCheckpointId) {
    query.compareToCheckpointNs = replay.checkpointNs;
    query.compareToCheckpointId = compareToCheckpointId;
  }

  return query;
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

export function RuntimeAuditWorkbench({
  sessionId,
  characters,
  runtime,
}: RuntimeAuditWorkbenchProps) {
  const [notice, setNotice] = useState<NoticeState | null>(null);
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
  const [isAuditPending, startAuditTransition] = useTransition();

  const selectedAuditSnapshot = runtimeAudit?.selectedSnapshot ?? null;
  const runtimeComparison = runtimeAudit?.comparison ?? null;
  const runtimeReplay = runtimeAudit?.replay ?? null;
  const workerTelemetry = runtimeAudit?.workerTelemetry ?? null;
  const caseTelemetry = runtimeAudit?.caseTelemetry ?? null;
  const auditedRuntime =
    selectedAuditSnapshot?.runtime ?? runtimeAudit?.runtime ?? runtime ?? null;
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
  const forkNamespaceCount = runtimeNamespaceCatalog.filter(
    (namespace) => namespace.kind === "fork",
  ).length;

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

  async function readRuntimeAudit(query: RuntimeAuditQuery) {
    const normalizedQuery = normalizeRuntimeAuditQuery(query);
    const audit = await getInvestigationRuntimeAudit(sessionId, normalizedQuery);

    setRuntimeAudit(audit);
    setRuntimeAuditQuery(normalizedQuery);
    setRuntimeAuditNamespaces(() => {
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

  function loadRuntimeAudit(query: RuntimeAuditQuery = runtimeAuditQuery) {
    startAuditTransition(async () => {
      try {
        setRuntimeAuditError(null);
        await readRuntimeAudit(query);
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
    setNotice(null);
    setRuntimeAudit(null);
    setRuntimeAuditError(null);
    setRuntimeAuditQuery(DEFAULT_RUNTIME_AUDIT_QUERY);
    setRuntimeAuditNamespaces([""]);
    setRuntimeAuditStepDraft("");
    setRuntimeCompareNamespaceDraft("");
    setRuntimeReplayAutoCompare(true);
    loadRuntimeAudit(DEFAULT_RUNTIME_AUDIT_QUERY);
  }, [sessionId]);

  function handleRuntimeNamespaceSelect(checkpointNs: string) {
    if (checkpointNs === currentRuntimeAuditNamespace) {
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
    loadRuntimeAudit({
      ...baseQuery,
      checkpointNs,
    });
  }

  function handleRuntimeCheckpointSelect(checkpointId: string) {
    loadRuntimeAudit({
      ...runtimeAuditQuery,
      checkpointId,
    });
  }

  function handleRuntimeSnapshotReset() {
    const {
      checkpointId: _selectedCheckpointId,
      compareToCheckpointId: _compareToCheckpointId,
      compareToCheckpointNs: _compareToCheckpointNs,
      ...baseQuery
    } = runtimeAuditQuery;

    loadRuntimeAudit(baseQuery);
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

      loadRuntimeAudit({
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

    loadRuntimeAudit(baseQuery);
  }

  function handleClearRuntimeFilters() {
    setRuntimeAuditStepDraft("");
    loadRuntimeAudit({
      checkpointNs: currentRuntimeAuditNamespace,
      limit: runtimeAuditQuery.limit ?? DEFAULT_RUNTIME_AUDIT_LIMIT,
      ...(runtimeAuditQuery.includeCaseTelemetry
        ? { includeCaseTelemetry: true }
        : {}),
      ...(typeof runtimeAuditQuery.caseHistoryLimit === "number"
        ? { caseHistoryLimit: runtimeAuditQuery.caseHistoryLimit }
        : {}),
    });
  }

  function handleLoadRuntimeComparison() {
    if (!selectedAuditCheckpointId) {
      return;
    }

    loadRuntimeAudit({
      ...runtimeAuditQuery,
      checkpointId: selectedAuditCheckpointId,
      compareToCheckpointNs: runtimeCompareNamespaceDraft,
    });
  }

  function handleClearRuntimeComparison() {
    const {
      compareToCheckpointId: _compareToCheckpointId,
      compareToCheckpointNs: _compareToCheckpointNs,
      ...baseQuery
    } = runtimeAuditQuery;

    loadRuntimeAudit(baseQuery);
  }

  function handleCreateRuntimeFork(checkpointId?: string) {
    startAuditTransition(async () => {
      try {
        setRuntimeAuditError(null);
        const result = await createRuntimeFork(sessionId, {
          ...(checkpointId ? { checkpointId } : {}),
          ...(currentRuntimeAuditNamespace
            ? { sourceCheckpointNs: currentRuntimeAuditNamespace }
            : {}),
        });
        const nextQuery = normalizeRuntimeAuditQuery({
          checkpointNs: result.fork.checkpointNs,
          limit: runtimeAuditQuery.limit ?? DEFAULT_RUNTIME_AUDIT_LIMIT,
          ...(runtimeAuditQuery.includeCaseTelemetry
            ? { includeCaseTelemetry: true }
            : {}),
          ...(typeof runtimeAuditQuery.caseHistoryLimit === "number"
            ? { caseHistoryLimit: runtimeAuditQuery.caseHistoryLimit }
            : {}),
        });

        setRuntimeAuditNamespaces((current) =>
          mergeRuntimeNamespaces(current, result.fork.checkpointNs),
        );
        setRuntimeAuditStepDraft("");
        await readRuntimeAudit(nextQuery);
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

  function handlePruneRuntimeForks() {
    startAuditTransition(async () => {
      try {
        setRuntimeAuditError(null);
        const result = await pruneRuntimeForks(sessionId, {
          ...(currentRuntimeAuditNamespace
            ? { keepCheckpointNs: [currentRuntimeAuditNamespace] }
            : {}),
        });
        const nextCheckpointNs =
          currentRuntimeAuditNamespace &&
          result.namespaces.some(
            (
              namespace: InvestigationRuntimeAudit["namespaces"][number],
            ) => namespace.checkpointNs === currentRuntimeAuditNamespace,
          )
            ? currentRuntimeAuditNamespace
            : "";
        const nextQuery = normalizeRuntimeAuditQuery({
          checkpointNs: nextCheckpointNs,
          limit: runtimeAuditQuery.limit ?? DEFAULT_RUNTIME_AUDIT_LIMIT,
          ...(runtimeAuditQuery.includeCaseTelemetry
            ? { includeCaseTelemetry: true }
            : {}),
          ...(typeof runtimeAuditQuery.caseHistoryLimit === "number"
            ? { caseHistoryLimit: runtimeAuditQuery.caseHistoryLimit }
            : {}),
          ...(runtimeAuditQuery.source ? { source: runtimeAuditQuery.source } : {}),
          ...(typeof runtimeAuditQuery.step === "number"
            ? { step: runtimeAuditQuery.step }
            : {}),
        });

        setRuntimeAuditNamespaces(
          result.namespaces.map(
            (namespace: InvestigationRuntimeAudit["namespaces"][number]) =>
              namespace.checkpointNs,
          ),
        );
        setRuntimeCompareNamespaceDraft(nextCheckpointNs);
        await readRuntimeAudit(nextQuery);
        setNotice({
          text:
            result.prunedCheckpointNs.length > 0
              ? `Se limpiaron ${result.prunedCheckpointNs.length} forks internos viejos.`
              : "No habia forks internos para limpiar.",
          tone: "default",
        });
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : "No se pudieron limpiar los forks internos.";

        setRuntimeAuditError(message);
        setNotice({
          text: message,
          tone: "warning",
        });
      }
    });
  }

  function handleRuntimeReplayJump(targetIndex: number) {
    if (!runtimeReplay) {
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
      buildRuntimeReplayQuery(
        runtimeReplay,
        checkpointId,
        compareToCheckpointId,
        runtimeAuditQuery.limit ?? DEFAULT_RUNTIME_AUDIT_LIMIT,
        runtimeAuditQuery.includeCaseTelemetry === true,
        runtimeAuditQuery.caseHistoryLimit,
      ),
    );
  }

  return (
    <>
      <section className="panel-block runtime-lab-toolbar-panel">
        <div className="runtime-debug-toolbar">
          <div>
            <span className="eyebrow">Runtime thread</span>
            <h2 className="section-title-sm">Runtime audit workbench</h2>
            <p className="runtime-debug-copy">
              Snapshot del thread persistido por LangGraph para inspeccionar
              escena activa, pausas, forks internos y replay tecnico.
            </p>
          </div>
          <div className="runtime-debug-actions">
            <button
              className="button button-secondary button-sm"
              disabled={isAuditPending}
              onClick={() => loadRuntimeAudit(runtimeAuditQuery)}
              type="button"
            >
              {isAuditPending ? "Cargando..." : "Refrescar snapshot"}
            </button>
            <button
              className="button button-secondary button-sm"
              disabled={isAuditPending || !selectedAuditCheckpointId}
              onClick={handleRuntimeSnapshotReset}
              type="button"
            >
              Volver al ultimo
            </button>
            <button
              className="button button-secondary button-sm"
              disabled={isAuditPending || !runtimeAudit}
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
      </section>

      {notice && (
        <div className="alert" data-tone={notice.tone} style={{ marginTop: 16 }}>
          {notice.text}
        </div>
      )}

      {runtimeAuditError && (
        <div className="alert" data-tone="warning" style={{ marginTop: 16 }}>
          {runtimeAuditError}
        </div>
      )}

      <section className="runtime-lab-layout">
        <aside className="runtime-lab-sidebar">
          <article className="detail-card">
            <span className="detail-label">Namespaces</span>
            <div className="runtime-chip-list runtime-chip-list-padded">
              {runtimeNamespaceCatalog.map((namespace) => (
                <button
                  className="runtime-chip runtime-chip-button"
                  data-active={
                    currentRuntimeAuditNamespace === namespace.checkpointNs
                  }
                  disabled={isAuditPending}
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
                    runtimeAudit?.checkpointing.checkpointCount ??
                    0}
                </span>
              </div>
            </div>
            <p className="runtime-debug-note">
              {describeRuntimeNamespace(currentRuntimeNamespaceInfo)}
            </p>
            <div className="runtime-debug-actions runtime-debug-actions-inline">
              <button
                className="button button-secondary button-sm"
                disabled={isAuditPending || forkNamespaceCount === 0}
                onClick={handlePruneRuntimeForks}
                type="button"
              >
                Limpiar forks viejos
              </button>
            </div>
            <p className="runtime-debug-note">
              Conserva siempre `root` y, si estas parado en un fork, tambien el
              namespace activo.
            </p>
          </article>

          <article className="detail-card">
            <span className="detail-label">Filtros internos</span>
            <div className="runtime-debug-filter-grid">
              <label className="runtime-debug-field">
                <span className="field-label">source</span>
                <select
                  className="select"
                  disabled={isAuditPending}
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
                  disabled={isAuditPending}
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
                disabled={isAuditPending}
                onClick={handleApplyRuntimeFilters}
                type="button"
              >
                Aplicar filtros
              </button>
              <button
                className="button button-secondary button-sm"
                disabled={isAuditPending}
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
                  {selectedAuditSnapshot ? "checkpoint fijo" : "ultimo snapshot"}
                </span>
              </div>
              <div className="runtime-debug-row">
                <strong>checkpoint</strong>
                <span>
                  {selectedAuditCheckpointId ??
                    runtimeAudit?.checkpointing.latestCheckpointId ??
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
                ? "Estas viendo un snapshot historico congelado dentro del namespace actual."
                : "Estas viendo el ultimo estado sincronizado del namespace activo."}
            </p>
          </article>

          <article className="detail-card">
            <span className="detail-label">Comparacion</span>
            {selectedAuditCheckpointId ? (
              <>
                <div className="runtime-debug-filter-grid runtime-debug-filter-grid-single">
                  <label className="runtime-debug-field">
                    <span className="field-label">contra namespace</span>
                    <select
                      className="select"
                      disabled={isAuditPending}
                      onChange={(event) =>
                        setRuntimeCompareNamespaceDraft(event.target.value)
                      }
                      value={runtimeCompareNamespaceDraft}
                    >
                      {runtimeNamespaceCatalog.map((namespace) => (
                        <option
                          key={namespace.checkpointNs || "root"}
                          value={namespace.checkpointNs}
                        >
                          {getRuntimeNamespaceLabel(namespace.checkpointNs)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="runtime-debug-actions runtime-debug-actions-inline">
                  <button
                    className="button button-secondary button-sm"
                    disabled={isAuditPending}
                    onClick={handleLoadRuntimeComparison}
                    type="button"
                  >
                    Comparar
                  </button>
                  <button
                    className="button button-secondary button-sm"
                    disabled={isAuditPending || !runtimeComparison}
                    onClick={handleClearRuntimeComparison}
                    type="button"
                  >
                    Limpiar comparacion
                  </button>
                </div>
                <p className="runtime-debug-note">
                  {runtimeComparison
                    ? `Comparando ${runtimeComparison.selectedCheckpointId} contra ${runtimeComparison.compareToCheckpointId} en ${getRuntimeNamespaceLabel(runtimeComparison.compareToCheckpointNs)}.`
                    : "Elegi un namespace de referencia para comparar este checkpoint contra otro head interno."}
                </p>
              </>
            ) : (
              <p className="runtime-debug-note">
                Selecciona un checkpoint para habilitar la comparacion entre
                snapshots.
              </p>
            )}
          </article>

          {runtimeReplay && (
            <article className="detail-card runtime-replay-card">
              <div className="runtime-replay-summary">
                <div>
                  <span className="detail-label">Replay guiado</span>
                  <h3 className="section-title-sm">
                    Paso {runtimeReplayStep} de {runtimeReplay.totalCheckpoints}
                  </h3>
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
                Este fork queda aislado del thread canonico. Recorre la cadena
                de checkpoints en orden cronologico para inspeccionar como
                evoluciona el runtime dentro de la rama interna.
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
                  Comparar automaticamente contra el paso previo del fork.
                </span>
              </label>

              <div className="runtime-debug-actions runtime-debug-actions-inline">
                <button
                  className="button button-secondary button-sm"
                  disabled={isAuditPending || runtimeReplay.currentIndex === 0}
                  onClick={() => handleRuntimeReplayJump(0)}
                  type="button"
                >
                  Ir al inicio
                </button>
                <button
                  className="button button-secondary button-sm"
                  disabled={isAuditPending || runtimeReplay.currentIndex === 0}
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
                    isAuditPending ||
                    runtimeReplay.currentIndex >= runtimeReplay.totalCheckpoints - 1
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
                    isAuditPending ||
                    runtimeReplay.currentIndex >= runtimeReplay.totalCheckpoints - 1
                  }
                  onClick={() =>
                    handleRuntimeReplayJump(runtimeReplay.totalCheckpoints - 1)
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
                  : "La navegacion mantiene el replay, pero no fuerza comparacion automatica."}
              </p>
            </article>
          )}
        </aside>

        <div className="runtime-lab-main">
          {!runtimeAudit && !runtimeAuditError && (
            <div className="empty-state runtime-lab-empty">
              {isAuditPending
                ? "Cargando runtime audit..."
                : "No hay snapshot cargado todavia para este thread."}
            </div>
          )}

          {runtimeAudit && (
            <>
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
                      <strong>ultimo</strong>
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
                      La API devolvio una ventana parcial de checkpoints para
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
                      <span>{auditedRuntime?.journal.length ?? 0} entradas</span>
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
                  <span className="detail-label">Worker telemetry</span>
                  {workerTelemetry ? (
                    <>
                      <div className="runtime-debug-list">
                        <div className="runtime-debug-row">
                          <strong>runs</strong>
                          <span>{workerTelemetry.runCount}</span>
                        </div>
                        <div className="runtime-debug-row">
                          <strong>calls</strong>
                          <span>{workerTelemetry.workerCallCount}</span>
                        </div>
                        <div className="runtime-debug-row">
                          <strong>skips</strong>
                          <span>{workerTelemetry.workerSkippedCount}</span>
                        </div>
                        <div className="runtime-debug-row">
                          <strong>multi-step</strong>
                          <span>{workerTelemetry.multiWorkerRunCount}</span>
                        </div>
                        <div className="runtime-debug-row">
                          <strong>max por run</strong>
                          <span>{workerTelemetry.maxWorkerCallCount}</span>
                        </div>
                        <div className="runtime-debug-row">
                          <strong>decision</strong>
                          <span>
                            {describeWorkerStrategy(
                              workerTelemetry.recommendedStrategy,
                            )}
                          </span>
                        </div>
                        <div className="runtime-debug-row">
                          <strong>confianza</strong>
                          <span>
                            {describeWorkerStrategyConfidence(
                              workerTelemetry.recommendedStrategyConfidence,
                            )}
                          </span>
                        </div>
                      </div>
                      <p className="runtime-debug-note">
                        {workerTelemetry.recommendedStrategyReason}
                      </p>
                      {workerTelemetry.sceneMetrics.length > 0 && (
                        <div className="runtime-chip-list">
                          {workerTelemetry.sceneMetrics.map((metric) => (
                            <span
                              className="runtime-chip"
                              key={`worker-scene-${metric.sceneKind}`}
                            >
                              {metric.sceneKind} · runs {metric.runCount} · calls{" "}
                              {metric.workerCallCount}
                            </span>
                          ))}
                        </div>
                      )}
                    </>
                  ) : (
                    <p className="runtime-debug-note">
                      Sin telemetria agregada de worker para este namespace.
                    </p>
                  )}
                </article>

                <article className="detail-card">
                  <span className="detail-label">Historial del caso</span>
                  {caseTelemetry ? (
                    <>
                      <div className="runtime-debug-list">
                        <div className="runtime-debug-row">
                          <strong>sesiones</strong>
                          <span>
                            {caseTelemetry.includedSessionCount} /{" "}
                            {caseTelemetry.sessionCount}
                          </span>
                        </div>
                        <div className="runtime-debug-row">
                          <strong>runs</strong>
                          <span>{caseTelemetry.runCount}</span>
                        </div>
                        <div className="runtime-debug-row">
                          <strong>calls</strong>
                          <span>{caseTelemetry.workerCallCount}</span>
                        </div>
                        <div className="runtime-debug-row">
                          <strong>multi-step</strong>
                          <span>{caseTelemetry.multiWorkerRunCount}</span>
                        </div>
                        <div className="runtime-debug-row">
                          <strong>decision</strong>
                          <span>
                            {describeWorkerStrategy(
                              caseTelemetry.recommendedStrategy,
                            )}
                          </span>
                        </div>
                        <div className="runtime-debug-row">
                          <strong>confianza</strong>
                          <span>
                            {describeWorkerStrategyConfidence(
                              caseTelemetry.recommendedStrategyConfidence,
                            )}
                          </span>
                        </div>
                      </div>
                      <p className="runtime-debug-note">
                        {caseTelemetry.recommendedStrategyReason}
                      </p>
                      <p className="runtime-debug-note">
                        Lectura cruzada sobre el namespace root de las sesiones
                        recientes del mismo caso.
                        {caseTelemetry.truncated
                          ? " El agregado esta truncado al limite actual del lab."
                          : ""}
                      </p>
                      {caseTelemetry.sessions.length > 0 && (
                        <div className="runtime-debug-list">
                          {caseTelemetry.sessions.map((entry) => (
                            <div
                              className="runtime-debug-row"
                              key={`case-worker-session-${entry.sessionId}`}
                            >
                              <span>
                                {entry.isCurrent
                                  ? `actual · ${truncate(entry.sessionId, 18)}`
                                  : truncate(entry.sessionId, 18)}
                              </span>
                              <span>
                                {entry.status} - runs {entry.runCount} - calls{" "}
                                {entry.workerCallCount} - {formatDateTime(entry.updatedAt)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  ) : (
                    <p className="runtime-debug-note">
                      Este snapshot no pidio agregacion cruzada por caso.
                    </p>
                  )}
                </article>

                <article className="detail-card">
                  <span className="detail-label">
                    Decision cruzada por escena
                  </span>
                  {caseTelemetry && caseTelemetry.sceneMetrics.length > 0 ? (
                    <div className="runtime-debug-metric-list">
                      {caseTelemetry.sceneMetrics.map((metric) => (
                        <div key={`case-worker-decision-${metric.sceneKind}`}>
                          <div className="runtime-debug-row">
                            <strong>{metric.sceneKind}</strong>
                            <span>
                              {describeWorkerStrategy(metric.recommendedStrategy)} -
                              confianza{" "}
                              {describeWorkerStrategyConfidence(
                                metric.recommendedStrategyConfidence,
                              )}
                            </span>
                          </div>
                          <div className="runtime-debug-row">
                            <span>
                              sesiones {metric.sessionCount} - runs {metric.runCount}
                            </span>
                            <span>
                              avg {formatWorkerAverage(metric.averageWorkerCallCount)} -
                              max {metric.maxWorkerCallCount}
                            </span>
                          </div>
                          <div className="runtime-debug-row">
                            <span>
                              selected {formatWorkerRate(metric.workerSelectionRate)} -
                              skip {formatWorkerRate(metric.workerSkipRate)}
                            </span>
                            <span>calls {metric.workerCallCount}</span>
                          </div>
                          <p className="runtime-debug-note">
                            {metric.recommendedStrategyReason}
                          </p>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="runtime-debug-note">
                      Todavia no hay suficiente historial cruzado para leer escenas del caso.
                    </p>
                  )}
                </article>

                <article className="detail-card">
                  <span className="detail-label">Decision por escena</span>
                  {workerTelemetry && workerTelemetry.sceneMetrics.length > 0 ? (
                    <div className="runtime-debug-metric-list">
                      {workerTelemetry.sceneMetrics.map((metric) => (
                        <div key={`worker-decision-${metric.sceneKind}`}>
                          <div className="runtime-debug-row">
                            <strong>{metric.sceneKind}</strong>
                            <span>
                              {describeWorkerStrategy(metric.recommendedStrategy)} -
                              confianza{" "}
                              {describeWorkerStrategyConfidence(
                                metric.recommendedStrategyConfidence,
                              )}
                            </span>
                          </div>
                          <div className="runtime-debug-row">
                            <span>
                              runs {metric.runCount} - selected{" "}
                              {formatWorkerRate(metric.workerSelectionRate)} - skip{" "}
                              {formatWorkerRate(metric.workerSkipRate)}
                            </span>
                            <span>
                              avg {formatWorkerAverage(metric.averageWorkerCallCount)} -
                              max {metric.maxWorkerCallCount}
                            </span>
                          </div>
                          <p className="runtime-debug-note">
                            {metric.recommendedStrategyReason}
                          </p>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="runtime-debug-note">
                      Todavia no hay escenas suficientes para una decision de worker.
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

                <article className="detail-card">
                  <span className="detail-label">Runs recientes</span>
                  {workerTelemetry && workerTelemetry.recentRuns.length > 0 ? (
                    <div className="runtime-debug-list">
                      {workerTelemetry.recentRuns.map((run) => (
                        <div
                          className="runtime-debug-row"
                          key={`${run.startCheckpointId}:${run.endCheckpointId}`}
                        >
                          <span>
                            {run.sceneKind}
                            {typeof run.runtimeTurn === "number"
                              ? ` · turno ${run.runtimeTurn}`
                              : ""}
                          </span>
                          <span>
                            {describeWorkerRoute(run)}
                            {run.completed ? " · cerrado" : " · abierto"}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="runtime-debug-note">
                      Todavia no hay runs scene-aware medidos para este namespace.
                    </p>
                  )}
                </article>
              </div>

              {runtimeComparison && (
                <div className="runtime-debug-grid">
                  <article className="detail-card">
                    <span className="detail-label">Resumen de comparacion</span>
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
                          {runtimeComparison.summary.selectedTurn ?? "sin dato"} /{" "}
                          {runtimeComparison.summary.compareToTurn ?? "sin dato"} ·
                          delta{" "}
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
                        El diff esta orientado a runtime, session y senales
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
                    Este thread todavia no expone checkpoints para la ventana
                    actual de auditoria.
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
                          disabled={isAuditPending}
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
                          disabled={isAuditPending}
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
        </div>
      </section>
    </>
  );
}
