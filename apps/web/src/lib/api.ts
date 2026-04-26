import type {
  AccusationResult,
  CaseSummary,
  CreateRuntimeForkCommand,
  CreateRuntimeForkResult,
  InvestigationBootstrap,
  InvestigationRuntimeAudit,
  InvestigationSessionSummary,
  PruneRuntimeForksCommand,
  PruneRuntimeForksResult,
  RequestAccusationReviewInterruptResult,
  RequestPlayerChoiceInterruptResult,
  ResumeAccusationReviewInterruptCommand,
  ResumeAccusationReviewInterruptResult,
  ResumePlayerChoiceInterruptCommand,
  ResumePlayerChoiceInterruptResult,
  SendMessageCommand,
  SendMessageResult,
  SubmitAccusationCommand,
} from "@detectives/contracts";

const apiOrigin = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000";
const normalizedApiOrigin = apiOrigin.replace(/\/$/, "");
const apiRoot = `${normalizedApiOrigin}/v1`;
const DEFAULT_REQUEST_TIMEOUT_MS = 2_500;
const CHAT_REQUEST_TIMEOUT_MS = 22_000;

export type RuntimeAuditQuery = {
  source?: "input" | "loop" | "update" | "fork";
  step?: number;
  checkpointId?: string;
  checkpointNs?: string;
  beforeCheckpointId?: string;
  compareToCheckpointNs?: string;
  compareToCheckpointId?: string;
  limit?: number;
  includeCaseTelemetry?: boolean;
  caseHistoryLimit?: number;
};

const fallbackCase: CaseSummary = {
  id: "backend-unavailable",
  title: "Backend unavailable",
  premise: "La API no respondio. Levanta el backend para cargar casos reales desde PostgreSQL.",
};

const fallbackBootstrap: InvestigationBootstrap = {
  case: fallbackCase,
  characters: [],
  evidence: [],
  suspectIds: [],
  session: {
    id: "offline-demo",
    caseId: fallbackCase.id,
    caseTitle: fallbackCase.title,
    status: "active",
    unlockedCharacterIds: [],
    unlockedEvidenceIds: [],
    flags: [],
    notes: ["La UI quedo sin datos porque la API no respondio."],
    messages: [
      {
        id: "offline-system",
        author: "system",
        content: "Levanta la API para cargar el caso desde PostgreSQL.",
        createdAt: new Date().toISOString(),
      },
    ],
  },
};

type RequestOptions = {
  timeoutMs?: number;
  sessionId?: string;
};

type StoredInvestigationSession = {
  caseId: string;
  sessionId: string;
  sessionToken: string;
  updatedAt: string;
};

const SESSION_REGISTRY_STORAGE_KEY = "detectives.investigationSessions.v1";

function getBrowserStorage(): Storage | null {
  return typeof globalThis.localStorage === "undefined"
    ? null
    : globalThis.localStorage;
}

function readSessionRegistry(): Record<string, StoredInvestigationSession> {
  const storage = getBrowserStorage();

  if (!storage) {
    return {};
  }

  try {
    const parsed = JSON.parse(
      storage.getItem(SESSION_REGISTRY_STORAGE_KEY) ?? "{}",
    );

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }

    return parsed as Record<string, StoredInvestigationSession>;
  } catch {
    return {};
  }
}

function writeSessionRegistry(
  registry: Record<string, StoredInvestigationSession>,
): void {
  const storage = getBrowserStorage();

  if (!storage) {
    return;
  }

  storage.setItem(SESSION_REGISTRY_STORAGE_KEY, JSON.stringify(registry));
}

export function rememberInvestigationSession(
  bootstrap: InvestigationBootstrap,
): void {
  if (!bootstrap.sessionToken) {
    return;
  }

  writeSessionRegistry({
    ...readSessionRegistry(),
    [bootstrap.case.id]: {
      caseId: bootstrap.case.id,
      sessionId: bootstrap.session.id,
      sessionToken: bootstrap.sessionToken,
      updatedAt: new Date().toISOString(),
    },
  });
}

export function getRememberedInvestigationSession(
  caseId: string,
): StoredInvestigationSession | null {
  return readSessionRegistry()[caseId] ?? null;
}

function getSessionToken(sessionId: string): string | null {
  return (
    Object.values(readSessionRegistry()).find(
      (entry) => entry.sessionId === sessionId,
    )?.sessionToken ?? null
  );
}

async function request<T>(path: string, init?: RequestInit, options?: RequestOptions): Promise<T> {
  const sessionToken = options?.sessionId
    ? getSessionToken(options.sessionId)
    : null;
  const response = await fetch(`${apiRoot}${path}`, {
    ...init,
    cache: "no-store",
    headers: {
      "Content-Type": "application/json",
      ...(sessionToken ? { "X-Session-Token": sessionToken } : {}),
      ...(init?.headers ?? {}),
    },
    signal: AbortSignal.timeout(options?.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`Request failed with status ${response.status}`);
  }

  return (await response.json()) as T;
}

export function resolveApiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) {
    return path;
  }

  return `${normalizedApiOrigin}${path.startsWith("/") ? path : `/${path}`}`;
}

export async function getCases(): Promise<{ cases: CaseSummary[]; offline: boolean }> {
  try {
    const cases = await request<CaseSummary[]>("/cases");
    return { cases, offline: false };
  } catch {
    return { cases: [], offline: true };
  }
}

export async function createInvestigation(caseId: string): Promise<InvestigationBootstrap> {
  const bootstrap = await request<InvestigationBootstrap>("/investigations", {
    method: "POST",
    body: JSON.stringify({
      caseId,
    }),
  });

  rememberInvestigationSession(bootstrap);
  return bootstrap;
}

export async function listInvestigations(caseId?: string): Promise<InvestigationSessionSummary[]> {
  const query = caseId ? `?caseId=${encodeURIComponent(caseId)}` : "";
  return request<InvestigationSessionSummary[]>(`/investigations${query}`);
}

export async function getInvestigation(sessionId: string): Promise<InvestigationBootstrap> {
  const bootstrap = await request<InvestigationBootstrap>(
    `/investigations/${sessionId}`,
    undefined,
    { sessionId },
  );

  rememberInvestigationSession(bootstrap);
  return bootstrap;
}

export async function getInvestigationRuntimeAudit(
  sessionId: string,
  query: RuntimeAuditQuery = {},
): Promise<InvestigationRuntimeAudit> {
  const params = new URLSearchParams();

  if (query.source) {
    params.set("source", query.source);
  }

  if (typeof query.step === "number") {
    params.set("step", String(query.step));
  }

  if (query.checkpointId) {
    params.set("checkpointId", query.checkpointId);
  }

  if (query.checkpointNs) {
    params.set("checkpointNs", query.checkpointNs);
  }

  if (query.beforeCheckpointId) {
    params.set("beforeCheckpointId", query.beforeCheckpointId);
  }

  if (query.compareToCheckpointNs !== undefined) {
    params.set("compareToCheckpointNs", query.compareToCheckpointNs);
  }

  if (query.compareToCheckpointId) {
    params.set("compareToCheckpointId", query.compareToCheckpointId);
  }

  if (typeof query.limit === "number") {
    params.set("limit", String(query.limit));
  }

  if (query.includeCaseTelemetry) {
    params.set("includeCaseTelemetry", "true");
  }

  if (typeof query.caseHistoryLimit === "number") {
    params.set("caseHistoryLimit", String(query.caseHistoryLimit));
  }

  const search = params.toString();

  return request<InvestigationRuntimeAudit>(
    `/investigations/${sessionId}/runtime${search ? `?${search}` : ""}`,
    undefined,
    { sessionId },
  );
}

export async function createRuntimeFork(
  sessionId: string,
  payload: CreateRuntimeForkCommand,
): Promise<CreateRuntimeForkResult> {
  return request<CreateRuntimeForkResult>(`/investigations/${sessionId}/runtime/forks`, {
    method: "POST",
    body: JSON.stringify(payload),
  }, { sessionId });
}

export async function pruneRuntimeForks(
  sessionId: string,
  payload: PruneRuntimeForksCommand,
): Promise<PruneRuntimeForksResult> {
  return request<PruneRuntimeForksResult>(
    `/investigations/${sessionId}/runtime/forks/prune`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    { sessionId },
  );
}

export async function postMessage(
  sessionId: string,
  payload: SendMessageCommand,
): Promise<SendMessageResult> {
  return request<SendMessageResult>(`/investigations/${sessionId}/messages`, {
    method: "POST",
    body: JSON.stringify(payload),
  }, {
    timeoutMs: CHAT_REQUEST_TIMEOUT_MS,
    sessionId,
  });
}

export async function requestPlayerChoiceInterrupt(
  sessionId: string,
): Promise<RequestPlayerChoiceInterruptResult> {
  return request<RequestPlayerChoiceInterruptResult>(
    `/investigations/${sessionId}/interrupts/player-choice`,
    {
      method: "POST",
    },
    { sessionId },
  );
}

export async function requestAccusationReviewInterrupt(
  sessionId: string,
): Promise<RequestAccusationReviewInterruptResult> {
  return request<RequestAccusationReviewInterruptResult>(
    `/investigations/${sessionId}/interrupts/accusation-review`,
    {
      method: "POST",
    },
    { sessionId },
  );
}

export async function resumePlayerChoiceInterrupt(
  sessionId: string,
  payload: ResumePlayerChoiceInterruptCommand,
): Promise<ResumePlayerChoiceInterruptResult> {
  return request<ResumePlayerChoiceInterruptResult>(
    `/investigations/${sessionId}/interrupts/player-choice/resume`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    { sessionId },
  );
}

export async function resumeAccusationReviewInterrupt(
  sessionId: string,
  payload: ResumeAccusationReviewInterruptCommand,
): Promise<ResumeAccusationReviewInterruptResult> {
  return request<ResumeAccusationReviewInterruptResult>(
    `/investigations/${sessionId}/interrupts/accusation-review/resume`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    { sessionId },
  );
}

export async function postAccusation(
  sessionId: string,
  payload: SubmitAccusationCommand,
): Promise<AccusationResult> {
  return request<AccusationResult>(`/investigations/${sessionId}/accusations`, {
    method: "POST",
    body: JSON.stringify(payload),
  }, { sessionId });
}
