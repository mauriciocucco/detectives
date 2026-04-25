import assert from "node:assert/strict";
import path from "node:path";

import { runTests } from "../../../test/support/test-harness.mjs";
import {
  createMockCloudinary,
  createMockWorker,
  createTestApp,
  requestJson,
} from "./support/api-test-kit.mjs";
import { prepareApiTestMode, resolveApiTestModes } from "./support/api-test-modes.mjs";
import {
  assertAccusationReviewInterrupts,
  assertCompanionSupportsHypothesisReview,
  assertCompanionWarnsAfterRepeatedOffTopicTurns,
  assertHealthEndpoint,
  assertEvidenceMediaIngestion,
  assertEvidenceMediaMultipartIngestion,
  assertEvidenceMediaIngestionWithCloudinary,
  assertInvestigationFlow,
  assertMessageRetriesReuseTheSameTurn,
  assertPlayerChoiceInterrupts,
  assertPlayerChoiceInterruptSubgraphs,
  assertRejectsAccusationAgainstNonSuspect,
  assertRejectsLockedCharacterMessage,
  assertRejectsLockedSuspectAccusation,
  assertRejectsUnknownCase,
  assertRepeatedUnlockIsIdempotent,
  assertRuntimeAuditEndpoint,
  assertRuntimeAuditCaseTelemetry,
  assertRuntimeAuditWorkerTelemetry,
  assertRuntimeCheckpointComparison,
  assertRuntimeCheckpointSelectionAndForks,
  assertRuntimeChainedForkNamespaces,
  assertRuntimeForkPruning,
  assertRuntimeForkReplay,
  assertRuntimePrimaryFlowsUseSubgraphs,
  assertRuntimeSceneSpecificLogic,
  assertRuntimeCheckpointsPersisted,
} from "./support/investigation-flow-fixture.mjs";

const modes = await resolveApiTestModes();
const tests = [];

for (const mode of modes) {
  const label = `[${mode.id}]`;
  const baseEnv = {
    DATABASE_URL: mode.id === "memory" ? "" : undefined,
    AGENT_WORKER_URL: "",
    AGENT_WORKER_TIMEOUT_MS: "2500",
  };

  tests.push({
    name: `health endpoint exposes dependency configuration for monitoring ${label}`,
    run: async () => {
      await prepareApiTestMode(mode);
      const testApp = await createTestApp(baseEnv);

      try {
        await assertHealthEndpoint(testApp.app, mode.expectedDependencies);
      } finally {
        await testApp.close();
      }
    },
  });

  tests.push({
    name: `investigation API covers create, resume, unlocks, and accusations ${label}`,
    run: async () => {
      await prepareApiTestMode(mode);
      const testApp = await createTestApp(baseEnv);

      try {
        const result = await assertInvestigationFlow(testApp.app);

        if (mode.id === "postgres") {
          await assertRuntimeCheckpointsPersisted(mode.databaseUrl, result.sessionId);
        }
      } finally {
        await testApp.close();
      }
    },
  });

  tests.push({
    name: `investigation companion can review evolving hypotheses ${label}`,
    run: async () => {
      await prepareApiTestMode(mode);
      const testApp = await createTestApp(baseEnv);

      try {
        await assertCompanionSupportsHypothesisReview(testApp.app);
      } finally {
        await testApp.close();
      }
    },
  });

  tests.push({
    name: `investigation companion marks repeated off-topic turns and keeps Vera in voice ${label}`,
    run: async () => {
      await prepareApiTestMode(mode);
      const testApp = await createTestApp(baseEnv);

      try {
        await assertCompanionWarnsAfterRepeatedOffTopicTurns(testApp.app);
      } finally {
        await testApp.close();
      }
    },
  });

  tests.push({
    name: `investigation API rejects unknown cases ${label}`,
    run: async () => {
      await prepareApiTestMode(mode);
      const testApp = await createTestApp(baseEnv);

      try {
        await assertRejectsUnknownCase(testApp.app);
      } finally {
        await testApp.close();
      }
    },
  });

  tests.push({
    name: `investigation API rejects messages to locked characters ${label}`,
    run: async () => {
      await prepareApiTestMode(mode);
      const testApp = await createTestApp(baseEnv);

      try {
        await assertRejectsLockedCharacterMessage(testApp.app);
      } finally {
        await testApp.close();
      }
    },
  });

  tests.push({
    name: `investigation API rejects accusations against locked suspects ${label}`,
    run: async () => {
      await prepareApiTestMode(mode);
      const testApp = await createTestApp(baseEnv);

      try {
        await assertRejectsLockedSuspectAccusation(testApp.app);
      } finally {
        await testApp.close();
      }
    },
  });

  tests.push({
    name: `investigation API rejects accusations against unlocked non-suspects ${label}`,
    run: async () => {
      await prepareApiTestMode(mode);
      const testApp = await createTestApp(baseEnv);

      try {
        await assertRejectsAccusationAgainstNonSuspect(testApp.app);
      } finally {
        await testApp.close();
      }
    },
  });

  tests.push({
    name: `investigation unlocks stay idempotent across repeated triggers ${label}`,
    run: async () => {
      await prepareApiTestMode(mode);
      const testApp = await createTestApp(baseEnv);

      try {
        await assertRepeatedUnlockIsIdempotent(testApp.app);
      } finally {
        await testApp.close();
      }
    },
  });

  tests.push({
    name: `investigation message retries reuse the same completed turn ${label}`,
    run: async () => {
      await prepareApiTestMode(mode);
      const testApp = await createTestApp(baseEnv);

      try {
        await assertMessageRetriesReuseTheSameTurn(testApp.app);
      } finally {
        await testApp.close();
      }
    },
  });

  tests.push({
    name: `investigation runtime pauses on player choice interrupts and resumes deterministically ${label}`,
    run: async () => {
      await prepareApiTestMode(mode);
      const testApp = await createTestApp(baseEnv);

      try {
        await assertPlayerChoiceInterrupts(testApp.app);
      } finally {
        await testApp.close();
      }
    },
  });

  tests.push({
    name: `investigation runtime routes player choice interrupts through flow-specific subgraphs ${label}`,
    run: async () => {
      await prepareApiTestMode(mode);
      const testApp = await createTestApp(baseEnv);

      try {
        await assertPlayerChoiceInterruptSubgraphs(testApp.app);
      } finally {
        await testApp.close();
      }
    },
  });

  tests.push({
    name: `investigation runtime routes message and accusation through dedicated subgraphs ${label}`,
    run: async () => {
      await prepareApiTestMode(mode);
      const testApp = await createTestApp(baseEnv);

      try {
        await assertRuntimePrimaryFlowsUseSubgraphs(testApp.app);
      } finally {
        await testApp.close();
      }
    },
  });

  tests.push({
    name: `investigation runtime applies scene-specific logic and policy scoping across scene-aware flows ${label}`,
    run: async () => {
      await prepareApiTestMode(mode);
      const testApp = await createTestApp(baseEnv);

      try {
        await assertRuntimeSceneSpecificLogic(testApp.app);
      } finally {
        await testApp.close();
      }
    },
  });

  tests.push({
    name: `investigation runtime supports accusation review interrupts with richer resume payloads ${label}`,
    run: async () => {
      await prepareApiTestMode(mode);
      const testApp = await createTestApp(baseEnv);

      try {
        await assertAccusationReviewInterrupts(testApp.app);
      } finally {
        await testApp.close();
      }
    },
  });

  tests.push({
    name: `investigation runtime audit exposes checkpoints and current runtime ${label}`,
    run: async () => {
      await prepareApiTestMode(mode);
      const testApp = await createTestApp(baseEnv);

      try {
        await assertRuntimeAuditEndpoint(testApp.app, mode.id);
      } finally {
        await testApp.close();
      }
    },
  });

  tests.push({
    name: `investigation runtime audit summarizes worker usage across scene-aware runs ${label}`,
    run: async () => {
      await prepareApiTestMode(mode);
      const testApp = await createTestApp(baseEnv);

      try {
        await assertRuntimeAuditWorkerTelemetry(testApp.app, mode.id);
      } finally {
        await testApp.close();
      }
    },
  });

  tests.push({
    name: `investigation runtime audit can aggregate worker strategy across recent sessions of the same case ${label}`,
    run: async () => {
      await prepareApiTestMode(mode);
      const testApp = await createTestApp(baseEnv);

      try {
        await assertRuntimeAuditCaseTelemetry(testApp.app, mode.id);
      } finally {
        await testApp.close();
      }
    },
  });

  tests.push({
    name: `investigation runtime audit can select checkpoints and create internal forks ${label}`,
    run: async () => {
      await prepareApiTestMode(mode);
      const testApp = await createTestApp(baseEnv);

      try {
        await assertRuntimeCheckpointSelectionAndForks(testApp.app, mode.id);
      } finally {
        await testApp.close();
      }
    },
  });

  tests.push({
    name: `investigation runtime audit can compare checkpoints across root and fork namespaces ${label}`,
    run: async () => {
      await prepareApiTestMode(mode);
      const testApp = await createTestApp(baseEnv);

      try {
        await assertRuntimeCheckpointComparison(testApp.app, mode.id);
      } finally {
        await testApp.close();
      }
    },
  });

  tests.push({
    name: `investigation runtime audit exposes guided replay state for internal forks ${label}`,
    run: async () => {
      await prepareApiTestMode(mode);
      const testApp = await createTestApp(baseEnv);

      try {
        await assertRuntimeForkReplay(testApp.app, mode.id);
      } finally {
        await testApp.close();
      }
    },
  });

  tests.push({
    name: `investigation runtime audit inventories chained forks across active namespaces ${label}`,
    run: async () => {
      await prepareApiTestMode(mode);
      const testApp = await createTestApp(baseEnv);

      try {
        await assertRuntimeChainedForkNamespaces(testApp.app, mode.id);
      } finally {
        await testApp.close();
      }
    },
  });

  tests.push({
    name: `investigation runtime audit can prune stale internal forks without touching root ${label}`,
    run: async () => {
      await prepareApiTestMode(mode);
      const testApp = await createTestApp(baseEnv);

      try {
        await assertRuntimeForkPruning(testApp.app, mode.id);
      } finally {
        await testApp.close();
      }
    },
  });

  if (mode.id !== "memory") {
    const mediaStorageRoot = path.join(process.cwd(), ".tmp-media-storage", mode.id);

    tests.push({
      name: `media ingestion persists assets and queues derivative jobs ${label}`,
      run: async () => {
        await prepareApiTestMode(mode);
        const testApp = await createTestApp({
          ...baseEnv,
          MEDIA_STORAGE_ROOT: mediaStorageRoot,
          MEDIA_STORAGE_PROVIDER: "local",
        });

        try {
          await assertEvidenceMediaIngestion(testApp.app, mediaStorageRoot);
        } finally {
          await testApp.close();
        }
      },
    });

    tests.push({
      name: `media ingestion accepts multipart uploads with local storage ${label}`,
      run: async () => {
        await prepareApiTestMode(mode);
        const mediaStorageRoot = path.join(process.cwd(), ".tmp-media-storage", `${mode.id}-multipart`);
        const testApp = await createTestApp({
          ...baseEnv,
          MEDIA_STORAGE_ROOT: mediaStorageRoot,
          MEDIA_STORAGE_PROVIDER: "local",
        });

        try {
          await assertEvidenceMediaMultipartIngestion(
            testApp.app,
            /^\/v1\/cases\/la-noche-del-medano\/evidence\/pickup-camera-frame\/media\/asset$/,
          );
        } finally {
          await testApp.close();
        }
      },
    });

    tests.push({
      name: `media ingestion supports Cloudinary storage adapters ${label}`,
      run: async () => {
        await prepareApiTestMode(mode);
        const cloudinary = await createMockCloudinary();
        const cloudinaryFolder = "detectives";
        const testApp = await createTestApp({
          ...baseEnv,
          CLOUDINARY_API_BASE_URL: cloudinary.url,
          CLOUDINARY_CLOUD_NAME: "demo",
          CLOUDINARY_FOLDER: cloudinaryFolder,
          CLOUDINARY_UPLOAD_PRESET: cloudinary.expectedUploadPreset,
          MEDIA_STORAGE_PROVIDER: "cloudinary",
        });

        try {
          await assertEvidenceMediaIngestionWithCloudinary(testApp.app, cloudinaryFolder);
          await assertEvidenceMediaMultipartIngestion(
            testApp.app,
            /^http:\/\/127\.0\.0\.1:\d+\/delivery\/image\?publicId=/,
          );
        } finally {
          await testApp.close();
          await cloudinary.close();
        }
      },
    });

    continue;
  }

  tests.push({
    name: `investigation API propagates worker traces when the worker returns a generated reply ${label}`,
    run: async () => {
      const worker = await createMockWorker((body) => ({
        body: {
          content: `Respuesta generada para ${body.character.id}.`,
          trace: {
            origin: "worker",
            provider: "openai",
            configuredProviderMode: "openai",
            status: "generated",
            reason: "generated",
            latencyMs: 12,
          },
        },
      }));

      const testApp = await createTestApp({
        ...baseEnv,
        AGENT_WORKER_URL: worker.url,
      });

      try {
        const created = await requestJson(testApp.app, {
          method: "POST",
          url: "/v1/investigations",
          payload: {
            caseId: "la-noche-del-medano",
          },
        });

        const replied = await requestJson(testApp.app, {
          method: "POST",
          url: `/v1/investigations/${created.payload.session.id}/messages`,
          payload: {
            characterId: "celeste-ibarra",
            content: "Necesito ordenar la cronologia de esa noche.",
          },
        });

        assert.equal(replied.statusCode, 201);
        assert.equal(
          replied.payload.session.messages.at(-1).content,
          "Respuesta generada para celeste-ibarra.",
        );
        assert.equal(replied.payload.replyTrace.origin, "worker");
        assert.equal(replied.payload.replyTrace.provider, "openai");
        assert.equal(replied.payload.replyTrace.status, "generated");
        assert.equal(replied.payload.replyTrace.reason, "generated");
      } finally {
        await testApp.close();
        await worker.close();
      }
    },
  });

  tests.push({
    name: `investigation API falls back cleanly when the worker times out ${label}`,
    run: async () => {
      const worker = await createMockWorker(
        async (body) =>
          new Promise((resolve) => {
            setTimeout(() => {
              resolve({
                body: {
                  content: `Tarde para ${body.character.id}.`,
                  trace: {
                    origin: "worker",
                    provider: "openai",
                    configuredProviderMode: "openai",
                    status: "generated",
                    reason: "generated",
                    latencyMs: 999,
                  },
                },
              });
            }, 80);
          }),
      );

      const testApp = await createTestApp({
        ...baseEnv,
        AGENT_WORKER_URL: worker.url,
        AGENT_WORKER_TIMEOUT_MS: "20",
      });

      try {
        const created = await requestJson(testApp.app, {
          method: "POST",
          url: "/v1/investigations",
          payload: {
            caseId: "la-noche-del-medano",
          },
        });

        const replied = await requestJson(testApp.app, {
          method: "POST",
          url: `/v1/investigations/${created.payload.session.id}/messages`,
          payload: {
            characterId: "celeste-ibarra",
            content: "Necesito ordenar la cronologia de esa noche.",
          },
        });

        assert.equal(replied.statusCode, 201);
        assert.equal(replied.payload.replyTrace.origin, "api");
        assert.equal(replied.payload.replyTrace.status, "fallback");
        assert.equal(replied.payload.replyTrace.reason, "worker_timeout");
        assert.match(
          replied.payload.session.messages.at(-1).content,
          /Necesito una contradiccion util, no intuiciones sueltas/i,
        );
      } finally {
        await testApp.close();
        await worker.close();
      }
    },
  });
}

await runTests(tests);
