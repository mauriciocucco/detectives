import assert from "node:assert/strict";
import { createServer } from "node:http";

import { runTests } from "../../../test/support/test-harness.mjs";

function createSession() {
  return {
    id: "session-1",
    caseId: "la-noche-del-medano",
    caseTitle: "La Noche del Medano",
    status: "active",
    unlockedCharacterIds: ["vera-salcedo"],
    unlockedEvidenceIds: [],
    flags: [],
    notes: [],
    messages: [],
  };
}

function createBootstrap() {
  return {
    case: {
      id: "la-noche-del-medano",
      title: "La Noche del Medano",
      premise: "Caso demo.",
    },
    characters: [],
    evidence: [],
    suspectIds: [],
    session: createSession(),
    sessionToken: "token-1",
  };
}

function createSessionSummary(id = "session-1", overrides = {}) {
  return {
    id,
    caseId: "la-noche-del-medano",
    caseTitle: "La Noche del Medano",
    status: "active",
    unlockedCharacterCount: 1,
    unlockedEvidenceCount: 0,
    messageCount: 3,
    createdAt: "2026-03-29T12:00:00.000Z",
    updatedAt: "2026-03-30T12:00:00.000Z",
    ...overrides,
  };
}

function createSendMessageResult() {
  return {
    session: createSession(),
    unlockedCharacters: [],
    unlockedEvidence: [],
    systemEvents: [],
  };
}

function createRuntimeAudit() {
  return {
    sessionId: "session-1",
    caseId: "la-noche-del-medano",
    caseTitle: "La Noche del Medano",
    status: "active",
    runtime: {
      threadId: "session-1",
      phase: "briefing",
      turn: 1,
      currentSceneId: "scene-briefing",
      journal: ["La partida arranco en briefing."],
      pendingChoices: [],
      trustByCharacter: {},
      suspicionByCharacter: {},
    },
    checkpointing: {
      backend: "memory",
      threadId: "session-1",
      checkpointCount: 1,
      returnedCheckpointCount: 1,
      truncated: false,
      latestCheckpointId: "checkpoint-1",
    },
    namespaces: [
      {
        checkpointNs: "",
        kind: "root",
        depth: 0,
        checkpointCount: 1,
        latestCheckpointId: "checkpoint-1",
      },
    ],
    checkpoints: [
      {
        checkpointId: "checkpoint-1",
        checkpointNs: "",
        createdAt: "2026-03-29T12:00:00.000Z",
        source: "input",
        step: 1,
        metadata: {
          source: "input",
        },
        channelValues: {
          sessionId: "session-1",
        },
        channelVersions: {
          session: 1,
        },
        versionsSeen: {},
        pendingWrites: [],
      },
    ],
    workerTelemetry: {
      checkpointNs: "",
      runCount: 1,
      completedRunCount: 1,
      workerSelectedCount: 1,
      workerSkippedCount: 0,
      workerCallCount: 1,
      multiWorkerRunCount: 0,
      maxWorkerCallCount: 1,
      recommendedStrategy: "gather_more_data",
      recommendedStrategyConfidence: "low",
      recommendedStrategyReason:
        "Solo hay 1 run medido para esta escena; falta base para decidir si amerita multi-step.",
      sceneMetrics: [
        {
          sceneKind: "briefing",
          runCount: 1,
          completedRunCount: 1,
          workerSelectedCount: 1,
          workerSkippedCount: 0,
          workerCallCount: 1,
          multiWorkerRunCount: 0,
          maxWorkerCallCount: 1,
          averageWorkerCallCount: 1,
          workerSelectionRate: 1,
          workerSkipRate: 0,
          recommendedStrategy: "gather_more_data",
          recommendedStrategyConfidence: "low",
          recommendedStrategyReason:
            "Solo hay 1 run medido para esta escena; falta base para decidir si amerita multi-step.",
        },
      ],
      recentRuns: [
        {
          startCheckpointId: "checkpoint-1",
          endCheckpointId: "checkpoint-1",
          sceneKind: "briefing",
          checkpointCount: 1,
          completed: true,
          workerSelected: true,
          workerSkipped: false,
          workerCallCount: 1,
          runtimeTurn: 1,
          latestSceneFlowStage: "briefing:message_completed",
        },
      ],
    },
  };
}

function createRuntimeForkResult() {
  return {
    sessionId: "session-1",
    caseId: "la-noche-del-medano",
    caseTitle: "La Noche del Medano",
    fork: {
      checkpointNs: "fork:checkpoint-1",
      sourceCheckpointNs: "",
      sourceCheckpointId: "checkpoint-1",
      checkpointCount: 1,
      latestCheckpointId: "checkpoint-1-fork",
    },
    snapshot: {
      checkpointId: "checkpoint-1-fork",
      checkpointNs: "fork:checkpoint-1",
      metadata: {},
      values: {
        sessionId: "session-1",
      },
      next: [],
      tasks: [],
    },
  };
}

function createPruneRuntimeForksResult() {
  return {
    sessionId: "session-1",
    caseId: "la-noche-del-medano",
    caseTitle: "La Noche del Medano",
    prunedCheckpointNs: ["fork:checkpoint-1"],
    namespaces: [
      {
        checkpointNs: "",
        kind: "root",
        depth: 0,
        checkpointCount: 2,
        latestCheckpointId: "checkpoint-2",
      },
      {
        checkpointNs: "fork:checkpoint-2",
        kind: "fork",
        depth: 1,
        checkpointCount: 1,
        latestCheckpointId: "checkpoint-2-fork",
        sourceCheckpointNs: "",
        sourceCheckpointId: "checkpoint-2",
      },
    ],
  };
}

function createAccusationReviewInterruptResult() {
  const session = createSession();

  session.runtime = {
    threadId: session.id,
    phase: "analysis",
    turn: 2,
    currentSceneId: "scene-analysis",
    journal: ["La teoria ya admite una acusacion guiada."],
    pendingChoices: [],
    pendingInterrupt: {
      kind: "accusation_review",
      suspects: [
        {
          suspectId: "malena-quiroga",
          label: "Acusar a Malena Quiroga",
          rationale: "Su acceso interno ya es una hipotesis visible.",
        },
      ],
    },
    trustByCharacter: {},
    suspicionByCharacter: {},
  };

  return {
    session,
    interrupt: session.runtime.pendingInterrupt,
  };
}

function createAccusationReviewResumeResult() {
  const session = createSession();

  session.status = "partial";
  session.runtime = {
    threadId: session.id,
    phase: "analysis",
    turn: 3,
    currentSceneId: "scene-analysis",
    journal: ["La acusacion guiada ya fue resuelta por el runtime."],
    pendingChoices: [],
    trustByCharacter: {},
    suspicionByCharacter: {
      "malena-quiroga": 2,
    },
  };

  return {
    verdict: "partial",
    summary: "La acusacion contra Malena abre una derivacion parcial.",
    session,
    unlockedCharacters: [],
    unlockedEvidence: [],
    suspectId: "malena-quiroga",
    rationale: "Su acceso operativo no explica todo el cautiverio.",
  };
}

function installLocalStorageMock() {
  const values = new Map();
  const previous = globalThis.localStorage;

  globalThis.localStorage = {
    getItem(key) {
      return values.has(key) ? values.get(key) : null;
    },
    setItem(key, value) {
      values.set(key, String(value));
    },
    removeItem(key) {
      values.delete(key);
    },
    clear() {
      values.clear();
    },
    key(index) {
      return Array.from(values.keys())[index] ?? null;
    },
    get length() {
      return values.size;
    },
  };

  return () => {
    if (previous === undefined) {
      delete globalThis.localStorage;
      return;
    }

    globalThis.localStorage = previous;
  };
}

async function withMockApi(routes, run) {
  const server = createServer(async (request, response) => {
    const route = routes[`${request.method} ${request.url}`];

    if (!route) {
      response.writeHead(404, {
        "Content-Type": "application/json",
      });
      response.end(JSON.stringify({ message: "Not found" }));
      return;
    }

    if (route.delayMs) {
      await new Promise((resolve) => setTimeout(resolve, route.delayMs));
    }

    route.assertRequest?.(request);

    response.writeHead(route.statusCode ?? 200, {
      "Content-Type": "application/json",
    });
    response.end(JSON.stringify(route.body));
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const address = server.address();

  if (!address || typeof address === "string") {
    throw new Error("Failed to resolve mock API address.");
  }

  const previousBaseUrl = process.env.NEXT_PUBLIC_API_BASE_URL;
  process.env.NEXT_PUBLIC_API_BASE_URL = `http://127.0.0.1:${address.port}`;

  try {
    const moduleUrl = new URL(
      `../src/lib/api.ts?cacheBust=${Date.now()}-${Math.random()}`,
      import.meta.url,
    );
    const api = await import(moduleUrl.href);

    await run(api);
  } finally {
    if (previousBaseUrl === undefined) {
      delete process.env.NEXT_PUBLIC_API_BASE_URL;
    } else {
      process.env.NEXT_PUBLIC_API_BASE_URL = previousBaseUrl;
    }

    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

const tests = [
  {
    name: "createInvestigation stores the session token and getInvestigation reuses it",
    run: async () => {
      const restoreStorage = installLocalStorageMock();

      try {
        await withMockApi(
          {
            "POST /v1/investigations": {
              statusCode: 201,
              body: createBootstrap(),
            },
            "GET /v1/investigations/session-1": {
              assertRequest: (request) => {
                assert.equal(request.headers["x-session-token"], "token-1");
              },
              body: createBootstrap(),
            },
          },
          async ({ createInvestigation, getInvestigation, getRememberedInvestigationSession }) => {
            const created = await createInvestigation("la-noche-del-medano");
            const remembered = getRememberedInvestigationSession("la-noche-del-medano");

            assert.equal(created.sessionToken, "token-1");
            assert.equal(remembered?.sessionId, "session-1");

            const resumed = await getInvestigation("session-1");
            assert.equal(resumed.session.id, "session-1");
          },
        );
      } finally {
        restoreStorage();
      }
    },
  },
  {
    name: "postMessage allows slower chat responses than the default request budget",
    run: async () => {
      const restoreStorage = installLocalStorageMock();
      try {
        await withMockApi(
          {
            "POST /v1/investigations/session-1/messages": {
              delayMs: 2_600,
              assertRequest: (request) => {
                assert.equal(request.headers["x-session-token"], "token-1");
              },
              body: createSendMessageResult(),
            },
          },
          async ({ postMessage, rememberInvestigationSession }) => {
            rememberInvestigationSession(createBootstrap());
            const result = await postMessage("session-1", {
              characterId: "vera-salcedo",
              content: "Hola Vera, todo bien?",
            });

            assert.equal(result.session.id, "session-1");
          },
        );
      } finally {
        restoreStorage();
      }
    },
  },
  {
    name: "getInvestigation keeps the shorter default timeout for regular reads",
    run: async () => {
      await withMockApi(
        {
          "GET /v1/investigations/session-1": {
            delayMs: 2_600,
            body: createBootstrap(),
          },
        },
        async ({ getInvestigation }) => {
          await assert.rejects(
            () => getInvestigation("session-1"),
            (error) =>
              error instanceof Error &&
              error.name === "TimeoutError" &&
              /timeout/i.test(error.message),
          );
        },
      );
    },
  },
  {
    name: "listInvestigations reads the session catalog endpoint",
    run: async () => {
      await withMockApi(
        {
          "GET /v1/investigations": {
            body: [
              createSessionSummary(),
              createSessionSummary("session-2", {
                caseId: "midnight-ledger",
                caseTitle: "Midnight Ledger",
                messageCount: 7,
              }),
            ],
          },
        },
        async ({ listInvestigations }) => {
          const sessions = await listInvestigations();

          assert.equal(sessions.length, 2);
          assert.equal(sessions[1]?.caseTitle, "Midnight Ledger");
        },
      );
    },
  },
  {
    name: "getInvestigationRuntimeAudit reads the runtime audit endpoint",
    run: async () => {
      await withMockApi(
        {
          "GET /v1/investigations/session-1/runtime": {
            body: createRuntimeAudit(),
          },
        },
        async ({ getInvestigationRuntimeAudit }) => {
          const audit = await getInvestigationRuntimeAudit("session-1");

          assert.equal(audit.checkpointing.backend, "memory");
          assert.equal(audit.checkpoints[0]?.checkpointId, "checkpoint-1");
        },
      );
    },
  },
  {
    name: "getInvestigationRuntimeAudit forwards query filters for internal replay",
    run: async () => {
      await withMockApi(
        {
          "GET /v1/investigations/session-1/runtime?source=loop&step=3&checkpointId=checkpoint-3&checkpointNs=fork%3Acheckpoint-1&compareToCheckpointNs=&compareToCheckpointId=checkpoint-5&limit=25&includeCaseTelemetry=true&caseHistoryLimit=8": {
            body: createRuntimeAudit(),
          },
        },
        async ({ getInvestigationRuntimeAudit }) => {
          const audit = await getInvestigationRuntimeAudit("session-1", {
            source: "loop",
            step: 3,
            checkpointId: "checkpoint-3",
            checkpointNs: "fork:checkpoint-1",
            compareToCheckpointNs: "",
            compareToCheckpointId: "checkpoint-5",
            limit: 25,
            includeCaseTelemetry: true,
            caseHistoryLimit: 8,
          });

          assert.equal(audit.sessionId, "session-1");
        },
      );
    },
  },
  {
    name: "createRuntimeFork posts to the internal runtime forks endpoint",
    run: async () => {
      await withMockApi(
        {
          "POST /v1/investigations/session-1/runtime/forks": {
            statusCode: 201,
            body: createRuntimeForkResult(),
          },
        },
        async ({ createRuntimeFork }) => {
          const result = await createRuntimeFork("session-1", {
            checkpointId: "checkpoint-1",
            sourceCheckpointNs: "",
          });

          assert.equal(result.fork.checkpointNs, "fork:checkpoint-1");
          assert.equal(result.fork.sourceCheckpointId, "checkpoint-1");
        },
      );
    },
  },
  {
    name: "pruneRuntimeForks posts pruning instructions for internal fork cleanup",
    run: async () => {
      await withMockApi(
        {
          "POST /v1/investigations/session-1/runtime/forks/prune": {
            statusCode: 201,
            body: createPruneRuntimeForksResult(),
          },
        },
        async ({ pruneRuntimeForks }) => {
          const result = await pruneRuntimeForks("session-1", {
            keepCheckpointNs: ["fork:checkpoint-2"],
          });

          assert.deepEqual(result.prunedCheckpointNs, ["fork:checkpoint-1"]);
          assert.equal(result.namespaces[1]?.checkpointNs, "fork:checkpoint-2");
        },
      );
    },
  },
  {
    name: "requestAccusationReviewInterrupt posts to the accusation review endpoint",
    run: async () => {
      await withMockApi(
        {
          "POST /v1/investigations/session-1/interrupts/accusation-review": {
            statusCode: 201,
            body: createAccusationReviewInterruptResult(),
          },
        },
        async ({ requestAccusationReviewInterrupt }) => {
          const result = await requestAccusationReviewInterrupt("session-1");

          assert.equal(result.interrupt.kind, "accusation_review");
          assert.equal(result.interrupt.suspects[0]?.suspectId, "malena-quiroga");
        },
      );
    },
  },
  {
    name: "resumeAccusationReviewInterrupt posts suspect and rationale to the resume endpoint",
    run: async () => {
      await withMockApi(
        {
          "POST /v1/investigations/session-1/interrupts/accusation-review/resume": {
            statusCode: 201,
            body: createAccusationReviewResumeResult(),
          },
        },
        async ({ resumeAccusationReviewInterrupt }) => {
          const result = await resumeAccusationReviewInterrupt("session-1", {
            suspectId: "malena-quiroga",
            rationale: "Su acceso operativo no explica todo el cautiverio.",
          });

          assert.equal(result.suspectId, "malena-quiroga");
          assert.equal(result.verdict, "partial");
        },
      );
    },
  },
];

await runTests(tests);
