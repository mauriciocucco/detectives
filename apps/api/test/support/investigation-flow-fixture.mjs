import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Pool } from "pg";

import { buildMultipartPayload, requestJson } from "./api-test-kit.mjs";

export async function assertHealthEndpoint(app, expectedDependencies) {
  const health = await requestJson(app, {
    method: "GET",
    url: "/v1/health",
  });

  assert.equal(health.statusCode, 200);
  assert.equal(health.payload.status, "ok");
  assert.equal(health.payload.service, "detectives-api");
  assert.deepEqual(health.payload.dependencies, expectedDependencies);
}

export async function assertInvestigationFlow(app) {
  const created = await requestJson(app, {
    method: "POST",
    url: "/v1/investigations",
    payload: {
      caseId: "la-noche-del-medano",
    },
  });

  assert.equal(created.statusCode, 201);
  assert.equal(created.payload.case.id, "la-noche-del-medano");
  assert.equal(created.payload.session.status, "active");
  assert.deepEqual(created.payload.suspectIds, [
    "malena-quiroga",
    "ezequiel-acosta",
    "nicolas-soria",
    "sergio-bardi",
  ]);
  assert.deepEqual(created.payload.characters.map((entry) => entry.id), [
    "vera-salcedo",
    "celeste-ibarra",
  ]);
  assert.deepEqual(created.payload.evidence.map((entry) => entry.id), [
    "pickup-camera-frame",
    "last-phone-ping",
  ]);
  assert.equal(created.payload.session.messages.at(-1).characterId, "vera-salcedo");
  assert.match(created.payload.session.messages.at(-1).content, /menos mal que llegaste/i);
  assert.equal(created.payload.session.runtime.phase, "briefing");
  assert.equal(created.payload.session.runtime.currentSceneId, "scene-briefing");
  assert.equal(created.payload.session.runtime.turn, 0);
  assert.equal(created.payload.session.runtime.threadId, created.payload.session.id);
  assert.equal(typeof created.payload.sessionToken, "string");
  assert.equal(created.payload.sessionToken.length > 0, true);
  assert.equal(created.payload.session.runtime.pendingChoices.length > 0, true);

  const sessionId = created.payload.session.id;

  const listedAfterCreate = await requestJson(app, {
    method: "GET",
    url: "/v1/investigations?caseId=la-noche-del-medano",
  });

  assert.equal(listedAfterCreate.statusCode, 403);

  const resumed = await requestJson(app, {
    method: "GET",
    url: `/v1/investigations/${sessionId}`,
  });

  assert.equal(resumed.statusCode, 200);
  assert.equal(resumed.payload.session.id, sessionId);
  assert.equal(resumed.payload.session.messages.length, 2);

  const missingTokenResume = await app.inject({
    method: "GET",
    url: `/v1/investigations/${sessionId}`,
  });

  assert.equal(missingTokenResume.statusCode, 403);

  const invalidTokenResume = await requestJson(app, {
    method: "GET",
    url: `/v1/investigations/${sessionId}`,
    headers: {
      "x-session-token": "not-the-session-token",
    },
  });

  assert.equal(invalidTokenResume.statusCode, 403);

  const firstUnlock = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/messages`,
    payload: {
      characterId: "celeste-ibarra",
      content: "Necesito revisar medanos, bosque, casilla y posible cautiverio en la zona sur.",
    },
  });

  assert.equal(firstUnlock.statusCode, 201);
  assert.deepEqual(firstUnlock.payload.unlockedCharacters.map((entry) => entry.id), [
    "malena-quiroga",
    "ezequiel-acosta",
    "nadia-funes",
    "sergio-bardi",
  ]);
  assert.deepEqual(firstUnlock.payload.unlockedEvidence.map((entry) => entry.id), [
    "storage-shed-photo",
  ]);
  assert.equal(firstUnlock.payload.replyTrace.origin, "api");
  assert.equal(firstUnlock.payload.replyTrace.status, "fallback");
  assert.equal(firstUnlock.payload.replyTrace.reason, "worker_disabled");
  assert.equal(
    firstUnlock.payload.session.messages.at(-1).metadata?.replyTrace?.reason,
    "worker_disabled",
  );
  assert.deepEqual(firstUnlock.payload.session.messages.at(-1).metadata?.unlockedCharacterIds, [
    "malena-quiroga",
    "ezequiel-acosta",
    "nadia-funes",
    "sergio-bardi",
  ]);
  assert.deepEqual(firstUnlock.payload.session.messages.at(-1).metadata?.unlockedEvidenceIds, [
    "storage-shed-photo",
  ]);
  assert.match(
    firstUnlock.payload.systemEvents[0],
    /casilla usada para el cautiverio/i,
  );
  assert.equal(firstUnlock.payload.session.runtime.phase, "interrogation");
  assert.equal(
    firstUnlock.payload.session.runtime.currentSceneId,
    "scene-interrogation:celeste-ibarra",
  );
  assert.equal(firstUnlock.payload.session.runtime.turn, 1);
  assert.equal(firstUnlock.payload.session.runtime.activeCharacterId, "celeste-ibarra");
  assert.equal(
    firstUnlock.payload.session.runtime.journal.some((entry) =>
      /Nueva evidencia: Foto de casilla de guardado/i.test(entry),
    ),
    true,
  );

  const secondUnlock = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/messages`,
    payload: {
      characterId: "malena-quiroga",
      content: "Necesito revisar llaves, recepcion, tablero y accesos a las cabanas.",
    },
  });

  assert.equal(secondUnlock.statusCode, 201);
  assert.deepEqual(secondUnlock.payload.unlockedEvidence.map((entry) => entry.id), [
    "cabin-master-key-log",
  ]);
  assert.deepEqual(secondUnlock.payload.unlockedCharacters, []);

  const thirdUnlock = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/messages`,
    payload: {
      characterId: "nadia-funes",
      content: "Quiero el audio, el mensaje y el reenvio del rescate.",
    },
  });

  assert.equal(thirdUnlock.statusCode, 201);
  assert.deepEqual(thirdUnlock.payload.unlockedEvidence.map((entry) => entry.id), [
    "ransom-audio-transcript",
  ]);
  assert.deepEqual(thirdUnlock.payload.unlockedCharacters, []);

  const resumedAfterUnlocks = await requestJson(app, {
    method: "GET",
    url: `/v1/investigations/${sessionId}`,
  });

  assert.equal(resumedAfterUnlocks.statusCode, 200);
  assert.equal(resumedAfterUnlocks.payload.session.messages.length, 8);
  assert.deepEqual(resumedAfterUnlocks.payload.characters.map((entry) => entry.id), [
    "vera-salcedo",
    "celeste-ibarra",
    "malena-quiroga",
    "ezequiel-acosta",
    "nadia-funes",
    "sergio-bardi",
  ]);
  assert.deepEqual(resumedAfterUnlocks.payload.evidence.map((entry) => entry.id), [
    "pickup-camera-frame",
    "last-phone-ping",
    "storage-shed-photo",
    "cabin-master-key-log",
    "ransom-audio-transcript",
  ]);

  const partialAccusation = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/accusations`,
    payload: {
      suspectId: "malena-quiroga",
      rationale:
        "Facilito accesos, horarios y cobertura interna, pero no parece ser quien sostuvo el cautiverio.",
    },
  });

  assert.equal(partialAccusation.statusCode, 201);
  assert.equal(partialAccusation.payload.verdict, "partial");
  assert.equal(partialAccusation.payload.session.status, "partial");
  assert.deepEqual(partialAccusation.payload.unlockedCharacters.map((entry) => entry.id), [
    "nicolas-soria",
  ]);
  assert.deepEqual(partialAccusation.payload.unlockedEvidence.map((entry) => entry.id), [
    "sand-sample-report",
  ]);
  assert.equal(partialAccusation.payload.session.runtime.phase, "analysis");
  assert.equal(partialAccusation.payload.session.runtime.currentSceneId, "scene-analysis");
  assert.equal(partialAccusation.payload.session.runtime.turn, 4);
  assert.equal(
    partialAccusation.payload.session.runtime.pendingChoices.some(
      (choice) => choice.kind === "submit_accusation",
    ),
    true,
  );

  const resumedAfterPartial = await requestJson(app, {
    method: "GET",
    url: `/v1/investigations/${sessionId}`,
  });

  assert.equal(resumedAfterPartial.statusCode, 200);
  assert.equal(resumedAfterPartial.payload.session.runtime.phase, "analysis");
  assert.equal(resumedAfterPartial.payload.session.runtime.currentSceneId, "scene-analysis");
  assert.equal("activeCharacterId" in resumedAfterPartial.payload.session.runtime, false);

  const correctAccusation = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/accusations`,
    payload: {
      suspectId: "nicolas-soria",
      rationale:
        "Tuvo acceso operativo real, manejo el traslado y la evidencia ya conecta cautiverio, arena y cobertura interna.",
    },
  });

  assert.equal(correctAccusation.statusCode, 201);
  assert.equal(correctAccusation.payload.verdict, "correct");
  assert.equal(correctAccusation.payload.session.status, "solved");
  assert.match(correctAccusation.payload.summary, /Nicol.s Soria ejecut. el secuestro/i);
  assert.equal(
    correctAccusation.payload.session.messages.at(-1).metadata?.accusation?.verdict,
    "correct",
  );
  assert.equal(correctAccusation.payload.session.runtime.phase, "resolution");
  assert.equal(correctAccusation.payload.session.runtime.currentSceneId, "scene-resolution");
  assert.equal(correctAccusation.payload.session.runtime.pendingChoices.length, 0);

  const blockedResolvedMessage = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/messages`,
    payload: {
      characterId: "vera-salcedo",
      content: "No deberia poder seguir hablando despues del cierre.",
    },
  });

  assert.equal(blockedResolvedMessage.statusCode, 400);
  assert.match(blockedResolvedMessage.payload.message, /already resolved/i);

  const blockedResolvedInterrupt = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/interrupts/player-choice`,
  });

  assert.equal(blockedResolvedInterrupt.statusCode, 400);
  assert.match(blockedResolvedInterrupt.payload.message, /already resolved/i);

  const listedAfterFlow = await requestJson(app, {
    method: "GET",
    url: "/v1/investigations?caseId=la-noche-del-medano",
  });

  assert.equal(listedAfterFlow.statusCode, 403);

  return {
    sessionId,
  };
}

export async function assertCompanionSupportsHypothesisReview(app) {
  const created = await requestJson(app, {
    method: "POST",
    url: "/v1/investigations",
    payload: {
      caseId: "la-noche-del-medano",
    },
  });

  const replied = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${created.payload.session.id}/messages`,
    payload: {
      characterId: "vera-salcedo",
      content: "Creo que la camioneta y los accesos pueden apuntar a alguien interno.",
    },
  });

  assert.equal(replied.statusCode, 201);
  assert.equal(replied.payload.replyTrace.status, "fallback");
  assert.match(
    replied.payload.session.messages.at(-1).content,
    /(hipotesis|intuicion|camioneta|accesos)/i,
  );
}

export async function assertCompanionWarnsAfterRepeatedOffTopicTurns(app) {
  const created = await requestJson(app, {
    method: "POST",
    url: "/v1/investigations",
    payload: {
      caseId: "la-noche-del-medano",
    },
  });

  const sessionId = created.payload.session.id;
  const turns = [
    "Tus cosas bien? Tu familia?",
    "Como jugo Boca anoche?",
    "Y que comiste hoy?",
  ];

  let latestPayload = null;

  for (const content of turns) {
    const response = await requestJson(app, {
      method: "POST",
      url: `/v1/investigations/${sessionId}/messages`,
      payload: {
        characterId: "vera-salcedo",
        content,
      },
    });

    assert.equal(response.statusCode, 201);
    latestPayload = response.payload;
  }

  const latestPlayerTurn = [...latestPayload.session.messages]
    .reverse()
    .find((message) => message.author === "player" && message.characterId === "vera-salcedo");

  assert.equal(latestPlayerTurn.metadata?.offTopic, true);
  assert.equal(latestPlayerTurn.metadata?.offTopicStreak, 3);
  assert.match(latestPayload.session.messages.at(-1).content, /despues charlamos|reloj corre/i);
  assert.doesNotMatch(latestPayload.session.messages.at(-1).content, /tensionamos/i);
}

export async function assertEvidenceMediaIngestion(app, storageRoot) {
  const fixtureRoot = path.join(process.cwd(), ".tmp-media-fixtures");
  const sourceFilePath = path.join(fixtureRoot, "pickup-camera-frame.txt");

  await mkdir(fixtureRoot, {
    recursive: true,
  });
  await writeFile(
    sourceFilePath,
    "La escena confirma el reloj detenido y la caja fuerte entreabierta.",
    "utf8",
  );

  try {
    const ingested = await requestJson(app, {
      method: "POST",
      url: "/v1/cases/la-noche-del-medano/evidence/pickup-camera-frame/media",
      payload: {
        sourceFilePath,
        fileName: "pickup-camera-frame.txt",
        mediaType: "text/plain; charset=utf-8",
        requestedDerivatives: ["thumbnail", "ocr"],
      },
    });

    assert.equal(ingested.statusCode, 201);
    assert.equal(ingested.payload.evidence.id, "pickup-camera-frame");
    assert.equal(ingested.payload.evidence.media.status, "pending");
    assert.equal(ingested.payload.evidence.media.asset.mediaType, "text/plain; charset=utf-8");
    assert.equal(ingested.payload.evidence.media.asset.source, "ingested");
    assert.equal(
      ingested.payload.evidence.media.asset.urlPath,
      "/v1/cases/la-noche-del-medano/evidence/pickup-camera-frame/media/asset",
    );
    assert.deepEqual(
      ingested.payload.evidence.media.derivatives.map((entry) => entry.kind),
      ["thumbnail", "ocr"],
    );
    assert.deepEqual(
      ingested.payload.queuedJobs.map((entry) => entry.operation),
      ["derive:thumbnail", "derive:ocr"],
    );

    const asset = await app.inject({
      method: "GET",
      url: "/v1/cases/la-noche-del-medano/evidence/pickup-camera-frame/media/asset",
    });

    assert.equal(asset.statusCode, 200);
    assert.match(asset.headers["content-type"], /text\/plain/i);
    assert.match(asset.headers["content-disposition"], /pickup-camera-frame\.txt/i);
    assert.equal(
      asset.body,
      "La escena confirma el reloj detenido y la caja fuerte entreabierta.",
    );
  } finally {
    await rm(fixtureRoot, {
      force: true,
      recursive: true,
    }).catch(() => undefined);
    await rm(storageRoot, {
      force: true,
      recursive: true,
    }).catch(() => undefined);
  }
}

export async function assertEvidenceMediaIngestionWithCloudinary(app, expectedFolderPrefix) {
  const fixtureRoot = path.join(process.cwd(), ".tmp-media-fixtures");
  const sourceFilePath = path.join(fixtureRoot, "pickup-camera-frame.txt");

  await mkdir(fixtureRoot, {
    recursive: true,
  });
  await writeFile(
    sourceFilePath,
    "La escena confirma el reloj detenido y la caja fuerte entreabierta.",
    "utf8",
  );

  try {
    const ingested = await requestJson(app, {
      method: "POST",
      url: "/v1/cases/la-noche-del-medano/evidence/pickup-camera-frame/media",
      payload: {
        sourceFilePath,
        fileName: "pickup-camera-frame.txt",
        mediaType: "text/plain; charset=utf-8",
        requestedDerivatives: ["thumbnail", "ocr"],
      },
    });

    assert.equal(ingested.statusCode, 201);
    assert.equal(ingested.payload.evidence.media.asset.storageProvider, "cloudinary");
    assert.match(
      ingested.payload.evidence.media.asset.storageKey,
      new RegExp(`^${expectedFolderPrefix}/cases/la-noche-del-medano/pickup-camera-frame/`, "i"),
    );
    assert.match(
      ingested.payload.evidence.media.asset.urlPath,
      /^http:\/\/127\.0\.0\.1:\d+\/delivery\/raw\?publicId=/,
    );

    const asset = await app.inject({
      method: "GET",
      url: "/v1/cases/la-noche-del-medano/evidence/pickup-camera-frame/media/asset",
    });

    assert.equal(asset.statusCode, 200);
    assert.equal(
      asset.body,
      "La escena confirma el reloj detenido y la caja fuerte entreabierta.",
    );
  } finally {
    await rm(fixtureRoot, {
      force: true,
      recursive: true,
    }).catch(() => undefined);
  }
}

export async function assertEvidenceMediaMultipartIngestion(app, expectedUrlPattern) {
  const payload = buildMultipartPayload({
    fields: {
      requestedDerivatives: ["thumbnail", "ocr"],
    },
    file: {
      content: "La escena confirma el reloj detenido y la caja fuerte entreabierta.",
      contentType: "application/pdf",
      filename: "pickup-camera-frame.pdf",
    },
  });

  const ingested = await requestJson(app, {
    method: "POST",
    url: "/v1/cases/la-noche-del-medano/evidence/pickup-camera-frame/media",
    headers: {
      "content-type": payload.contentType,
    },
    payload: payload.body,
  });

  assert.equal(ingested.statusCode, 201, JSON.stringify(ingested.payload));
  assert.equal(ingested.payload.evidence.id, "pickup-camera-frame");
  assert.equal(ingested.payload.evidence.media.asset.fileName, "pickup-camera-frame.pdf");
  assert.equal(ingested.payload.evidence.media.asset.mediaType, "application/pdf");
  assert.match(ingested.payload.evidence.media.asset.urlPath, expectedUrlPattern);

  const asset = await app.inject({
    method: "GET",
    url: "/v1/cases/la-noche-del-medano/evidence/pickup-camera-frame/media/asset",
  });

  assert.equal(asset.statusCode, 200);
  assert.equal(
    asset.body,
    "La escena confirma el reloj detenido y la caja fuerte entreabierta.",
  );
}

export async function assertRejectsUnknownCase(app) {
  const created = await requestJson(app, {
    method: "POST",
    url: "/v1/investigations",
    payload: {
      caseId: "missing-case",
    },
  });

  assert.equal(created.statusCode, 404);
  assert.match(created.payload.message, /Case missing-case was not found/i);
}

export async function assertRejectsLockedCharacterMessage(app) {
  const created = await requestJson(app, {
    method: "POST",
    url: "/v1/investigations",
    payload: {
      caseId: "la-noche-del-medano",
    },
  });

  const response = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${created.payload.session.id}/messages`,
    payload: {
      characterId: "nicolas-soria",
      content: "Contame tu coartada completa.",
    },
  });

  assert.equal(response.statusCode, 400);
  assert.match(response.payload.message, /Character nicolas-soria is not unlocked/i);

  const resumed = await requestJson(app, {
    method: "GET",
    url: `/v1/investigations/${created.payload.session.id}`,
  });

  assert.equal(resumed.statusCode, 200);
  assert.equal(resumed.payload.session.messages.length, 2);
}

export async function assertRejectsLockedSuspectAccusation(app) {
  const created = await requestJson(app, {
    method: "POST",
    url: "/v1/investigations",
    payload: {
      caseId: "la-noche-del-medano",
    },
  });

  const accusation = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${created.payload.session.id}/accusations`,
    payload: {
      suspectId: "nicolas-soria",
      rationale: "No deberia poder acusar a alguien todavia bloqueado.",
    },
  });

  assert.equal(accusation.statusCode, 400);
  assert.match(accusation.payload.message, /Suspect nicolas-soria is not unlocked/i);

  const resumed = await requestJson(app, {
    method: "GET",
    url: `/v1/investigations/${created.payload.session.id}`,
  });

  assert.equal(resumed.statusCode, 200);
  assert.equal(resumed.payload.session.status, "active");
  assert.equal(resumed.payload.session.messages.length, 2);
}

export async function assertRejectsAccusationAgainstNonSuspect(app) {
  const created = await requestJson(app, {
    method: "POST",
    url: "/v1/investigations",
    payload: {
      caseId: "la-noche-del-medano",
    },
  });

  const accusation = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${created.payload.session.id}/accusations`,
    payload: {
      suspectId: "celeste-ibarra",
      rationale: "No deberia poder acusar a un personaje aliado aunque este desbloqueado.",
    },
  });

  assert.equal(accusation.statusCode, 400);
  assert.match(accusation.payload.message, /not accusable/i);

  const resumed = await requestJson(app, {
    method: "GET",
    url: `/v1/investigations/${created.payload.session.id}`,
  });

  assert.equal(resumed.statusCode, 200);
  assert.equal(resumed.payload.session.status, "active");
  assert.equal(resumed.payload.session.messages.length, 2);
}

export async function assertRepeatedUnlockIsIdempotent(app) {
  const created = await requestJson(app, {
    method: "POST",
    url: "/v1/investigations",
    payload: {
      caseId: "la-noche-del-medano",
    },
  });

  const sessionId = created.payload.session.id;
  const bootstrapUnlock = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/messages`,
    payload: {
      characterId: "celeste-ibarra",
      content: "Necesito revisar medanos, bosque, casilla y cautiverio en la zona sur.",
    },
  });
  const firstAttempt = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/messages`,
    payload: {
      characterId: "malena-quiroga",
      content: "Necesito revisar llaves, recepcion, tablero y accesos a las cabanas.",
    },
  });

  const secondAttempt = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/messages`,
    payload: {
      characterId: "malena-quiroga",
      content: "Volvamos sobre las llaves maestras y el tablero de recepcion.",
    },
  });

  assert.equal(bootstrapUnlock.statusCode, 201);
  assert.equal(firstAttempt.statusCode, 201);
  assert.equal(secondAttempt.statusCode, 201);
  assert.deepEqual(firstAttempt.payload.unlockedEvidence.map((entry) => entry.id), [
    "cabin-master-key-log",
  ]);
  assert.deepEqual(secondAttempt.payload.unlockedEvidence, []);
  assert.deepEqual(secondAttempt.payload.systemEvents, []);
  assert.deepEqual(secondAttempt.payload.session.messages.at(-1).metadata?.systemEvents ?? [], []);

  const resumed = await requestJson(app, {
    method: "GET",
    url: `/v1/investigations/${sessionId}`,
  });

  assert.equal(resumed.statusCode, 200);
  assert.deepEqual(resumed.payload.session.flags, ["celeste-medanos", "malena-keys"]);
  assert.equal(
    resumed.payload.session.notes.filter((note) =>
      /movimiento irregular en el tablero de llaves/i.test(note),
    ).length,
    1,
  );
  assert.equal(
    resumed.payload.evidence.filter((entry) => entry.id === "cabin-master-key-log").length,
    1,
  );
}

export async function assertMessageRetriesReuseTheSameTurn(app) {
  const created = await requestJson(app, {
    method: "POST",
    url: "/v1/investigations",
    payload: {
      caseId: "la-noche-del-medano",
    },
  });

  const sessionId = created.payload.session.id;
  const clientTurnId = "retry-turn-1";
  const payload = {
    characterId: "vera-salcedo",
    content: "Hola Vera, todo bien?",
    clientTurnId,
  };

  const firstAttempt = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/messages`,
    payload,
  });

  const secondAttempt = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/messages`,
    payload,
  });

  assert.equal(firstAttempt.statusCode, 201);
  assert.equal(secondAttempt.statusCode, 201);
  assert.equal(firstAttempt.payload.session.messages.length, 4);
  assert.equal(secondAttempt.payload.session.messages.length, 4);
  assert.equal(secondAttempt.payload.session.messages.at(-1).metadata?.clientTurnId, clientTurnId);
  assert.equal(secondAttempt.payload.replyTrace?.reason, firstAttempt.payload.replyTrace?.reason);
  assert.equal(
    secondAttempt.payload.session.messages.filter(
      (message) => message.metadata?.clientTurnId === clientTurnId,
    ).length,
    2,
  );
}

async function assertPlayerChoiceFlowRecorded(app, sessionId, expectedKind) {
  const audit = await requestJson(app, {
    method: "GET",
    url: `/v1/investigations/${sessionId}/runtime`,
  });

  assert.equal(audit.statusCode, 200);
  const routedCheckpoint = audit.payload.checkpoints.find(
    (checkpoint) =>
      checkpoint.channelValues.playerChoiceRoute === expectedKind &&
      checkpoint.channelValues.playerChoiceStage === `${expectedKind}:completed`,
  );

  assert.ok(routedCheckpoint);

  const selected = await requestJson(app, {
    method: "GET",
    url:
      `/v1/investigations/${sessionId}/runtime?checkpointId=` +
      encodeURIComponent(routedCheckpoint.checkpointId),
  });

  assert.equal(selected.statusCode, 200);
  assert.equal(selected.payload.selectedSnapshot.values.playerChoiceRoute, expectedKind);
  assert.equal(
    selected.payload.selectedSnapshot.values.playerChoiceStage,
    `${expectedKind}:completed`,
  );
  assert.equal(selected.payload.selectedSnapshot.values.playerChoiceResult.kind, expectedKind);
}

async function assertAccusationReviewFlowRecorded(app, sessionId, expectedSuspectId) {
  const audit = await requestJson(app, {
    method: "GET",
    url: `/v1/investigations/${sessionId}/runtime`,
  });

  assert.equal(audit.statusCode, 200);
  const routedCheckpoint = audit.payload.checkpoints.find(
    (checkpoint) =>
      checkpoint.channelValues.accusationReviewStage === "accusation_review:completed" &&
      checkpoint.channelValues.accusationInput?.suspectId === expectedSuspectId,
  );

  assert.ok(routedCheckpoint);

  const selected = await requestJson(app, {
    method: "GET",
    url:
      `/v1/investigations/${sessionId}/runtime?checkpointId=` +
      encodeURIComponent(routedCheckpoint.checkpointId),
  });

  assert.equal(selected.statusCode, 200);
  assert.equal(
    selected.payload.selectedSnapshot.values.accusationReviewStage,
    "accusation_review:completed",
  );
  assert.equal(
    selected.payload.selectedSnapshot.values.accusationInput.suspectId,
    expectedSuspectId,
  );
}

async function assertMessageFlowRecorded(
  app,
  sessionId,
  expectedCharacterId,
  expectedSceneKind = "interrogation",
  options = {},
) {
  const {
    expectedSceneMode,
    expectedObjectivePatterns = [],
    expectedForbiddenPatterns = [],
    expectedThreadLimit,
    expectedNoteLimit,
  } = options;
  const audit = await requestJson(app, {
    method: "GET",
    url: `/v1/investigations/${sessionId}/runtime`,
  });

  assert.equal(audit.statusCode, 200);

  const routedCheckpoint = audit.payload.checkpoints.find(
    (checkpoint) =>
      checkpoint.channelValues.messageFlowStage === "message:completed" &&
      checkpoint.channelValues.sceneFlowKind === expectedSceneKind &&
      checkpoint.channelValues.preparedTurn?.replyRequest?.character?.id === expectedCharacterId,
  );

  assert.ok(routedCheckpoint);

  const selected = await requestJson(app, {
    method: "GET",
    url:
      `/v1/investigations/${sessionId}/runtime?checkpointId=` +
      encodeURIComponent(routedCheckpoint.checkpointId),
  });

  assert.equal(selected.statusCode, 200);
  assert.equal(selected.payload.selectedSnapshot.values.messageFlowStage, "message:completed");
  assert.equal(selected.payload.selectedSnapshot.values.sceneFlowKind, expectedSceneKind);
  assert.equal(
    selected.payload.selectedSnapshot.values.sceneFlowStage,
    `${expectedSceneKind}:message_completed`,
  );
  if (expectedSceneMode) {
    assert.equal(selected.payload.selectedSnapshot.values.sceneSemantics.mode, expectedSceneMode);
  }
  assert.equal(
    selected.payload.selectedSnapshot.values.preparedTurn.replyRequest.character.id,
    expectedCharacterId,
  );

  if (
    expectedObjectivePatterns.length > 0 ||
    expectedForbiddenPatterns.length > 0 ||
    typeof expectedThreadLimit === "number" ||
    typeof expectedNoteLimit === "number"
  ) {
    const policy = selected.payload.selectedSnapshot.values.preparedTurn.replyRequest.dialoguePolicy;
    assert.ok(policy);

    for (const pattern of expectedObjectivePatterns) {
      assert.match(policy.objectives.join(" "), pattern);
    }

    for (const pattern of expectedForbiddenPatterns) {
      assert.match(policy.forbiddenTopics.join(" "), pattern);
    }

    if (typeof expectedThreadLimit === "number") {
      assert.equal(
        selected.payload.selectedSnapshot.values.preparedTurn.replyRequest.recentThreadMessages
          .length <= expectedThreadLimit,
        true,
      );
    }

    if (typeof expectedNoteLimit === "number") {
      assert.equal(
        selected.payload.selectedSnapshot.values.preparedTurn.replyRequest.notes.length <=
          expectedNoteLimit,
        true,
      );
    }
  }
}

async function assertAccusationFlowRecorded(
  app,
  sessionId,
  expectedSuspectId,
  expectedSceneKind,
  options = {},
) {
  const {
    expectedSceneMode,
  } = options;
  const audit = await requestJson(app, {
    method: "GET",
    url: `/v1/investigations/${sessionId}/runtime`,
  });

  assert.equal(audit.statusCode, 200);

  const routedCheckpoint = audit.payload.checkpoints.find(
    (checkpoint) =>
      checkpoint.channelValues.accusationFlowStage === "accusation:completed" &&
      checkpoint.channelValues.sceneFlowKind === expectedSceneKind &&
      checkpoint.channelValues.accusationInput?.suspectId === expectedSuspectId,
  );

  assert.ok(routedCheckpoint);

  const selected = await requestJson(app, {
    method: "GET",
    url:
      `/v1/investigations/${sessionId}/runtime?checkpointId=` +
      encodeURIComponent(routedCheckpoint.checkpointId),
  });

  assert.equal(selected.statusCode, 200);
  assert.equal(
    selected.payload.selectedSnapshot.values.accusationFlowStage,
    "accusation:completed",
  );
  assert.equal(selected.payload.selectedSnapshot.values.sceneFlowKind, expectedSceneKind);
  assert.equal(
    selected.payload.selectedSnapshot.values.sceneFlowStage,
    `${expectedSceneKind}:accusation_completed`,
  );
  if (expectedSceneMode) {
    assert.equal(selected.payload.selectedSnapshot.values.sceneSemantics.mode, expectedSceneMode);
  }
  assert.equal(
    selected.payload.selectedSnapshot.values.accusationInput.suspectId,
    expectedSuspectId,
  );
}

function stripCheckpointNamespace(checkpoint) {
  const { checkpointNs, metadata = {}, ...rest } = checkpoint;

  return {
    ...rest,
    metadata: stripForkOriginMetadata(metadata),
  };
}

function stripSnapshotNamespace(snapshot) {
  const { checkpointNs, metadata = {}, tasks = [], ...rest } = snapshot;

  return {
    ...rest,
    metadata: stripForkOriginMetadata(metadata),
    tasks: tasks.map(({ id, ...task }) => task),
  };
}

function stripForkOriginMetadata(metadata) {
  const {
    forkSourceCheckpointId: _forkSourceCheckpointId,
    forkSourceCheckpointNs: _forkSourceCheckpointNs,
    ...rest
  } = metadata ?? {};

  return rest;
}

function assertCheckpointChain(checkpoints, checkpointNs) {
  assert.equal(checkpoints.length > 0, true);

  for (const [index, checkpoint] of checkpoints.entries()) {
    assert.equal(checkpoint.checkpointNs, checkpointNs);

    const parent = checkpoints[index + 1];

    if (parent) {
      assert.equal(checkpoint.parentCheckpointId, parent.checkpointId);
      continue;
    }

    assert.equal("parentCheckpointId" in checkpoint, false);
  }
}

export async function assertPlayerChoiceInterrupts(app) {
  const created = await requestJson(app, {
    method: "POST",
    url: "/v1/investigations",
    payload: {
      caseId: "la-noche-del-medano",
    },
  });

  const sessionId = created.payload.session.id;
  const requested = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/interrupts/player-choice`,
  });

  assert.equal(requested.statusCode, 201);
  assert.equal(requested.payload.interrupt.kind, "player_choice");
  assert.equal(requested.payload.session.runtime.pendingInterrupt.kind, "player_choice");
  assert.equal(requested.payload.interrupt.choices.length > 0, true);

  const chosen =
    requested.payload.interrupt.choices.find((choice) => choice.kind === "contact_character") ??
    requested.payload.interrupt.choices[0];

  assert.ok(chosen);

  const blockedMessage = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/messages`,
    payload: {
      characterId: "vera-salcedo",
      content: "Quiero seguir sin elegir una interrupcion.",
    },
  });

  assert.equal(blockedMessage.statusCode, 400);
  assert.match(blockedMessage.payload.message, /waiting for a player choice/i);

  const resumedSnapshot = await requestJson(app, {
    method: "GET",
    url: `/v1/investigations/${sessionId}`,
  });

  assert.equal(resumedSnapshot.statusCode, 200);
  assert.equal(resumedSnapshot.payload.session.runtime.pendingInterrupt.kind, "player_choice");

  const resumed = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/interrupts/player-choice/resume`,
    payload: {
      choiceId: chosen.id,
    },
  });

  assert.equal(resumed.statusCode, 201);
  assert.equal(resumed.payload.choice.id, chosen.id);
  assert.equal(Boolean(resumed.payload.session.runtime.pendingInterrupt), false);
  assert.equal(
    resumed.payload.session.runtime.journal.some((entry) => /Decidiste/i.test(entry)),
    true,
  );

  if (chosen.kind === "contact_character" && chosen.targetId) {
    assert.equal(resumed.payload.session.runtime.phase, "interrogation");
    assert.equal(
      resumed.payload.session.runtime.currentSceneId,
      `scene-interrogation:${chosen.targetId}`,
    );
    assert.equal(resumed.payload.session.runtime.activeCharacterId, chosen.targetId);
  } else if (chosen.kind === "review_evidence") {
    assert.equal(resumed.payload.session.runtime.phase, "analysis");
    assert.equal(resumed.payload.session.runtime.currentSceneId, "scene-analysis");
  } else {
    assert.equal(resumed.payload.session.runtime.phase, "accusation");
    assert.equal(resumed.payload.session.runtime.currentSceneId, "scene-accusation");
  }

  const afterResume = await requestJson(app, {
    method: "GET",
    url: `/v1/investigations/${sessionId}`,
  });

  assert.equal(afterResume.statusCode, 200);
  assert.equal(
    afterResume.payload.session.runtime.currentSceneId,
    resumed.payload.session.runtime.currentSceneId,
  );
  assert.equal(
    afterResume.payload.session.runtime.phase,
    resumed.payload.session.runtime.phase,
  );

  await assertPlayerChoiceFlowRecorded(app, sessionId, chosen.kind);
}

export async function assertPlayerChoiceInterruptSubgraphs(app) {
  const reviewCreated = await requestJson(app, {
    method: "POST",
    url: "/v1/investigations",
    payload: {
      caseId: "la-noche-del-medano",
    },
  });

  const reviewSessionId = reviewCreated.payload.session.id;
  const reviewUnlock = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${reviewSessionId}/messages`,
    payload: {
      characterId: "celeste-ibarra",
      content: "Necesito revisar medanos, bosque, casilla y posible cautiverio en la zona sur.",
    },
  });

  assert.equal(reviewUnlock.statusCode, 201);

  const reviewInterrupt = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${reviewSessionId}/interrupts/player-choice`,
  });

  assert.equal(reviewInterrupt.statusCode, 201);

  const reviewChoice = reviewInterrupt.payload.interrupt.choices.find(
    (choice) => choice.kind === "review_evidence",
  );

  assert.ok(reviewChoice);

  const reviewResume = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${reviewSessionId}/interrupts/player-choice/resume`,
    payload: {
      choiceId: reviewChoice.id,
    },
  });

  assert.equal(reviewResume.statusCode, 201);
  assert.equal(reviewResume.payload.session.runtime.phase, "analysis");
  assert.equal(reviewResume.payload.session.runtime.currentSceneId, "scene-analysis");
  await assertPlayerChoiceFlowRecorded(app, reviewSessionId, "review_evidence");

  const accusationCreated = await requestJson(app, {
    method: "POST",
    url: "/v1/investigations",
    payload: {
      caseId: "la-noche-del-medano",
    },
  });

  const accusationSessionId = accusationCreated.payload.session.id;
  const accusationUnlocks = [
    {
      characterId: "celeste-ibarra",
      content: "Necesito revisar medanos, bosque, casilla y posible cautiverio en la zona sur.",
    },
    {
      characterId: "malena-quiroga",
      content: "Necesito revisar llaves, recepcion, tablero y accesos a las cabanas.",
    },
    {
      characterId: "nadia-funes",
      content: "Quiero el audio, el mensaje y el reenvio del rescate.",
    },
  ];

  for (const payload of accusationUnlocks) {
    const unlocked = await requestJson(app, {
      method: "POST",
      url: `/v1/investigations/${accusationSessionId}/messages`,
      payload,
    });

    assert.equal(unlocked.statusCode, 201);
  }

  const accusationInterrupt = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${accusationSessionId}/interrupts/player-choice`,
  });

  assert.equal(accusationInterrupt.statusCode, 201);

  const accusationChoice = accusationInterrupt.payload.interrupt.choices.find(
    (choice) => choice.kind === "submit_accusation",
  );

  assert.ok(accusationChoice);

  const accusationResume = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${accusationSessionId}/interrupts/player-choice/resume`,
    payload: {
      choiceId: accusationChoice.id,
    },
  });

  assert.equal(accusationResume.statusCode, 201);
  assert.equal(accusationResume.payload.session.runtime.phase, "accusation");
  assert.equal(accusationResume.payload.session.runtime.currentSceneId, "scene-accusation");
  await assertPlayerChoiceFlowRecorded(app, accusationSessionId, "submit_accusation");
}

export async function assertRuntimePrimaryFlowsUseSubgraphs(app) {
  const created = await requestJson(app, {
    method: "POST",
    url: "/v1/investigations",
    payload: {
      caseId: "la-noche-del-medano",
    },
  });

  const sessionId = created.payload.session.id;
  const firstMessage = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/messages`,
    payload: {
      characterId: "celeste-ibarra",
      content: "Necesito revisar medanos, bosque, casilla y posible cautiverio en la zona sur.",
    },
  });

  assert.equal(firstMessage.statusCode, 201);
  await assertMessageFlowRecorded(app, sessionId, "celeste-ibarra", "interrogation", {
    expectedSceneMode: "witness_breakthrough",
    expectedObjectivePatterns: [/Ordenar un testimonio util/i],
    expectedForbiddenPatterns: [/No transformar un testimonio en prueba concluyente/i],
    expectedThreadLimit: 4,
    expectedNoteLimit: 5,
  });

  const accusation = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/accusations`,
    payload: {
      suspectId: "malena-quiroga",
      rationale:
        "Facilito accesos, horarios y cobertura interna, pero no parece ser quien sostuvo el cautiverio.",
    },
  });

  assert.equal(accusation.statusCode, 201);
  assert.equal(accusation.payload.verdict, "partial");
  await assertAccusationFlowRecorded(app, sessionId, "malena-quiroga", "analysis", {
    expectedSceneMode: "theory_reopened",
  });
}

export async function assertRuntimeSceneSpecificLogic(app) {
  const sceneCreated = await requestJson(app, {
    method: "POST",
    url: "/v1/investigations",
    payload: {
      caseId: "la-noche-del-medano",
    },
  });

  const sceneSessionId = sceneCreated.payload.session.id;
  const briefingReview = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sceneSessionId}/messages`,
    payload: {
      characterId: "vera-salcedo",
      content: "Ordename el arranque con la camioneta, la senal del telefono y el primer contacto util.",
    },
  });

  assert.equal(briefingReview.statusCode, 201);
  assert.equal(briefingReview.payload.session.runtime.phase, "briefing");
  assert.equal(briefingReview.payload.session.runtime.currentSceneId, "scene-briefing");
  assert.equal(
    briefingReview.payload.session.runtime.pendingChoices.some(
      (choice) => choice.kind === "submit_accusation",
    ),
    false,
  );
  assert.match(briefingReview.payload.session.runtime.lastSceneSummary, /briefing ordenado/i);
  assert.equal(
    briefingReview.payload.session.runtime.journal.some((entry) =>
      /Vera dejo el briefing apuntado/i.test(entry),
    ),
    true,
  );
  await assertMessageFlowRecorded(app, sceneSessionId, "vera-salcedo", "briefing", {
    expectedSceneMode: "opening_alignment",
    expectedObjectivePatterns: [/Ordenar el siguiente frente operativo/i],
    expectedForbiddenPatterns: [/No presentar una acusacion como si el caso ya estuviera resuelto/i],
    expectedThreadLimit: 4,
    expectedNoteLimit: 5,
  });

  const firstUnlock = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sceneSessionId}/messages`,
    payload: {
      characterId: "celeste-ibarra",
      content: "Necesito revisar medanos, bosque, casilla y posible cautiverio en la zona sur.",
    },
  });

  assert.equal(firstUnlock.statusCode, 201);
  assert.equal(firstUnlock.payload.session.runtime.phase, "interrogation");
  assert.equal(
    firstUnlock.payload.session.runtime.trustByCharacter["celeste-ibarra"] >= 2,
    true,
  );
  assert.match(
    firstUnlock.payload.session.runtime.lastSceneSummary,
    /interrogatorio util con Celeste Ibarra/i,
  );
  assert.equal(
    firstUnlock.payload.session.runtime.journal.some((entry) =>
      /Celeste Ibarra ordeno una linea util|La escena queda anclada/i.test(entry),
    ),
    true,
  );
  await assertMessageFlowRecorded(app, sceneSessionId, "celeste-ibarra", "interrogation", {
    expectedSceneMode: "witness_breakthrough",
    expectedObjectivePatterns: [/Ordenar un testimonio util/i],
    expectedForbiddenPatterns: [/No transformar un testimonio en prueba concluyente/i],
    expectedThreadLimit: 4,
    expectedNoteLimit: 5,
  });

  const accusationInterrupt = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sceneSessionId}/interrupts/player-choice`,
  });

  assert.equal(accusationInterrupt.statusCode, 201);
  const accusationChoice = accusationInterrupt.payload.interrupt.choices.find(
    (choice) => choice.kind === "submit_accusation",
  );

  assert.ok(accusationChoice);

  const accusationResume = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sceneSessionId}/interrupts/player-choice/resume`,
    payload: {
      choiceId: accusationChoice.id,
    },
  });

  assert.equal(accusationResume.statusCode, 201);
  assert.equal(accusationResume.payload.session.runtime.phase, "accusation");
  assert.equal(accusationResume.payload.session.runtime.currentSceneId, "scene-accusation");

  const accusationReview = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sceneSessionId}/messages`,
    payload: {
      characterId: "vera-salcedo",
      content: "Antes de acusar, tensame la teoria con lo que ya tenemos visible.",
    },
  });

  assert.equal(accusationReview.statusCode, 201);
  assert.equal(accusationReview.payload.session.runtime.phase, "accusation");
  assert.match(
    accusationReview.payload.session.runtime.lastSceneSummary,
    /acusacion preparada|acusacion en revision/i,
  );
  assert.equal(
    accusationReview.payload.session.runtime.journal.some((entry) =>
      /Vera tenso la teoria|La acusacion potencial queda sostenida/i.test(entry),
    ),
    true,
  );
  await assertMessageFlowRecorded(app, sceneSessionId, "vera-salcedo", "accusation", {
    expectedSceneMode: "theory_pressure",
    expectedObjectivePatterns: [/Tensar la teoria principal/i],
    expectedForbiddenPatterns: [/No dictar condena, confesion ni cierre de caso/i],
    expectedThreadLimit: 3,
    expectedNoteLimit: 4,
  });

  const wrongAccusation = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sceneSessionId}/accusations`,
    payload: {
      suspectId: "ezequiel-acosta",
      rationale:
        "Tiene una contradiccion de recorrido y acceso a la camioneta, pero no termina de cerrar toda la logistica.",
    },
  });

  assert.equal(wrongAccusation.statusCode, 201);
  assert.equal(wrongAccusation.payload.verdict, "wrong");
  assert.equal(wrongAccusation.payload.session.runtime.phase, "accusation");
  assert.equal(wrongAccusation.payload.session.runtime.currentSceneId, "scene-accusation");
  assert.match(wrongAccusation.payload.session.runtime.lastSceneSummary, /acusacion en disputa/i);
  assert.equal(
    wrongAccusation.payload.session.runtime.journal.some((entry) =>
      /La acusacion contra Ezequiel Acosta no cerro el caso/i.test(entry),
    ),
    true,
  );
  await assertAccusationFlowRecorded(app, sceneSessionId, "ezequiel-acosta", "accusation", {
    expectedSceneMode: "submission_commitment",
  });

  const created = await requestJson(app, {
    method: "POST",
    url: "/v1/investigations",
    payload: {
      caseId: "la-noche-del-medano",
    },
  });

  const sessionId = created.payload.session.id;
  const firstUnlockForFieldwork = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/messages`,
    payload: {
      characterId: "celeste-ibarra",
      content: "Necesito revisar medanos, bosque, casilla y posible cautiverio en la zona sur.",
    },
  });

  assert.equal(firstUnlockForFieldwork.statusCode, 201);

  const fieldworkReview = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/messages`,
    payload: {
      characterId: "vera-salcedo",
      content: "Ordename los frentes abiertos con la casilla, la camioneta y los contactos nuevos.",
    },
  });

  assert.equal(fieldworkReview.statusCode, 201);
  assert.equal(fieldworkReview.payload.session.runtime.phase, "fieldwork");
  assert.equal(fieldworkReview.payload.session.runtime.currentSceneId, "scene-fieldwork");
  assert.equal(
    fieldworkReview.payload.session.runtime.pendingChoices.some(
      (choice) => choice.kind === "submit_accusation",
    ),
    false,
  );
  assert.match(fieldworkReview.payload.session.runtime.lastSceneSummary, /fieldwork ordenado/i);
  assert.equal(
    fieldworkReview.payload.session.runtime.journal.some((entry) =>
      /Vera ordeno el trabajo de campo/i.test(entry),
    ),
    true,
  );
  await assertMessageFlowRecorded(app, sessionId, "vera-salcedo", "fieldwork", {
    expectedObjectivePatterns: [/Ordenar los frentes abiertos|Ordenar los frentes abiertos y priorizar/i],
    expectedForbiddenPatterns: [/No presentar trabajo de campo como una acusacion cerrada/i],
    expectedThreadLimit: 4,
    expectedNoteLimit: 5,
  });

  const malenaUnlock = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/messages`,
    payload: {
      characterId: "malena-quiroga",
      content: "Necesito revisar llaves, recepcion, tablero y accesos a las cabanas.",
    },
  });

  assert.equal(malenaUnlock.statusCode, 201);
  assert.equal(malenaUnlock.payload.session.runtime.phase, "interrogation");
  assert.equal(
    malenaUnlock.payload.session.runtime.suspicionByCharacter["malena-quiroga"] >= 2,
    true,
  );
  assert.match(
    malenaUnlock.payload.session.runtime.lastSceneSummary,
    /interrogatorio productivo|interrogatorio sostenido/i,
  );
  await assertMessageFlowRecorded(app, sessionId, "malena-quiroga", "interrogation", {
    expectedSceneMode: "suspect_breakthrough",
    expectedObjectivePatterns: [/Presionar contradicciones verificables/i],
    expectedForbiddenPatterns: [/No confirmar autoria, motivo final ni cierre del caso/i],
    expectedThreadLimit: 4,
    expectedNoteLimit: 5,
  });

  const nadiaUnlock = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/messages`,
    payload: {
      characterId: "nadia-funes",
      content: "Quiero el audio, el mensaje y el reenvio del rescate.",
    },
  });

  assert.equal(nadiaUnlock.statusCode, 201);

  const partialAccusation = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/accusations`,
    payload: {
      suspectId: "malena-quiroga",
      rationale:
        "Facilito accesos, horarios y cobertura interna, pero no parece ser quien sostuvo el cautiverio.",
    },
  });

  assert.equal(partialAccusation.statusCode, 201);
  assert.equal(partialAccusation.payload.session.runtime.phase, "analysis");
  assert.equal(
    partialAccusation.payload.session.runtime.suspicionByCharacter["malena-quiroga"] >= 4,
    true,
  );
  assert.equal(
    partialAccusation.payload.session.runtime.suspicionByCharacter["nicolas-soria"] >= 1,
    true,
  );
  assert.match(partialAccusation.payload.session.runtime.lastSceneSummary, /analisis reabierto/i);
  assert.equal(
    partialAccusation.payload.session.runtime.journal.some((entry) =>
      /Nuevo frente de analisis/i.test(entry),
    ),
    true,
  );
  await assertAccusationFlowRecorded(app, sessionId, "malena-quiroga", "analysis", {
    expectedSceneMode: "theory_reopened",
  });

  const analysisReview = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/messages`,
    payload: {
      characterId: "vera-salcedo",
      content: "Cruzame arena, llaves y audio para ver si ya cierra una teoria.",
    },
  });

  assert.equal(analysisReview.statusCode, 201);
  assert.equal(analysisReview.payload.session.runtime.phase, "analysis");
  assert.match(
    analysisReview.payload.session.runtime.lastSceneSummary,
    /analisis (consolidado|abierto)/i,
  );
  assert.equal(
    analysisReview.payload.session.runtime.journal.some((entry) =>
      /Vera cruzo|Vera ordeno la teoria/i.test(entry),
    ),
    true,
  );
  assert.equal(
    analysisReview.payload.session.runtime.pendingChoices.some(
      (choice) => choice.kind === "submit_accusation",
    ),
    true,
  );
  await assertMessageFlowRecorded(app, sessionId, "vera-salcedo", "analysis", {
    expectedSceneMode: "theory_consolidation",
    expectedObjectivePatterns: [/Cruzar evidencia, tiempos y sospechosos/i],
    expectedForbiddenPatterns: [/No presentar una teoria como condena final/i],
    expectedThreadLimit: 4,
    expectedNoteLimit: 5,
  });

  const correctAccusation = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/accusations`,
    payload: {
      suspectId: "nicolas-soria",
      rationale:
        "Tuvo acceso operativo real, manejo el traslado y la evidencia ya conecta cautiverio, arena y cobertura interna.",
    },
  });

  assert.equal(correctAccusation.statusCode, 201);
  assert.equal(correctAccusation.payload.session.runtime.phase, "resolution");
  assert.equal(
    correctAccusation.payload.session.runtime.suspicionByCharacter["nicolas-soria"],
    6,
  );
  assert.match(
    correctAccusation.payload.session.runtime.lastSceneSummary,
    /resoluci.n cerrada:/i,
  );
  assert.equal(
    correctAccusation.payload.session.runtime.journal.some((entry) =>
      /Caso cerrado sobre Nicol.s Soria/i.test(entry),
    ),
    true,
  );
  await assertAccusationFlowRecorded(app, sessionId, "nicolas-soria", "resolution", {
    expectedSceneMode: "case_closed",
  });
}

export async function assertAccusationReviewInterrupts(app) {
  const created = await requestJson(app, {
    method: "POST",
    url: "/v1/investigations",
    payload: {
      caseId: "la-noche-del-medano",
    },
  });

  const sessionId = created.payload.session.id;
  const unlocked = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/messages`,
    payload: {
      characterId: "celeste-ibarra",
      content: "Necesito revisar medanos, bosque, casilla y posible cautiverio en la zona sur.",
    },
  });

  assert.equal(unlocked.statusCode, 201);

  const requested = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/interrupts/accusation-review`,
  });

  assert.equal(requested.statusCode, 201);
  assert.equal(requested.payload.interrupt.kind, "accusation_review");
  assert.equal(requested.payload.session.runtime.pendingInterrupt.kind, "accusation_review");
  assert.equal(requested.payload.interrupt.suspects.length > 0, true);

  const suspect = requested.payload.interrupt.suspects.find(
    (entry) => entry.suspectId === "malena-quiroga",
  );

  assert.ok(suspect);

  const blockedMessage = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/messages`,
    payload: {
      characterId: "vera-salcedo",
      content: "Quiero seguir sin resolver la acusacion guiada.",
    },
  });

  assert.equal(blockedMessage.statusCode, 400);
  assert.match(blockedMessage.payload.message, /waiting for an accusation review/i);

  const blockedAccusation = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/accusations`,
    payload: {
      suspectId: suspect.suspectId,
      rationale: "No deberia poder acusar por afuera mientras la pausa sigue abierta.",
    },
  });

  assert.equal(blockedAccusation.statusCode, 400);
  assert.match(blockedAccusation.payload.message, /waiting for an accusation review/i);

  const resumed = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/interrupts/accusation-review/resume`,
    payload: {
      suspectId: suspect.suspectId,
      rationale:
        "Facilito accesos, horarios y cobertura interna, pero no parece ser quien sostuvo el cautiverio.",
    },
  });

  assert.equal(resumed.statusCode, 201);
  assert.equal(resumed.payload.suspectId, suspect.suspectId);
  assert.equal(resumed.payload.verdict, "partial");
  assert.equal(Boolean(resumed.payload.session.runtime.pendingInterrupt), false);
  assert.equal(resumed.payload.session.runtime.phase, "analysis");
  assert.equal(resumed.payload.session.runtime.currentSceneId, "scene-analysis");
  assert.equal(
    resumed.payload.session.runtime.journal.some((entry) => /Acusaste a malena-quiroga/i.test(entry)),
    true,
  );

  const afterResume = await requestJson(app, {
    method: "GET",
    url: `/v1/investigations/${sessionId}`,
  });

  assert.equal(afterResume.statusCode, 200);
  assert.equal(afterResume.payload.session.status, "partial");
  assert.equal(afterResume.payload.session.runtime.phase, "analysis");
  assert.equal(afterResume.payload.session.runtime.currentSceneId, "scene-analysis");

  await assertAccusationReviewFlowRecorded(app, sessionId, suspect.suspectId);
}

export async function assertRuntimeAuditEndpoint(app, expectedBackend) {
  const created = await requestJson(app, {
    method: "POST",
    url: "/v1/investigations",
    payload: {
      caseId: "la-noche-del-medano",
    },
  });

  const sessionId = created.payload.session.id;
  const firstUnlock = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/messages`,
    payload: {
      characterId: "celeste-ibarra",
      content: "Necesito revisar medanos, bosque, casilla y posible cautiverio en la zona sur.",
    },
  });

  assert.equal(firstUnlock.statusCode, 201);

  const interrupt = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/interrupts/player-choice`,
  });

  assert.equal(interrupt.statusCode, 201);

  const audit = await requestJson(app, {
    method: "GET",
    url: `/v1/investigations/${sessionId}/runtime`,
  });

  assert.equal(audit.statusCode, 200);
  assert.equal(audit.payload.sessionId, sessionId);
  assert.equal(audit.payload.caseId, "la-noche-del-medano");
  assert.equal(audit.payload.checkpointing.backend, expectedBackend);
  assert.equal(audit.payload.checkpointing.threadId, sessionId);
  assert.equal(audit.payload.checkpointing.checkpointCount > 0, true);
  assert.equal(audit.payload.checkpointing.returnedCheckpointCount > 0, true);
  assert.equal(audit.payload.checkpointing.latestCheckpointId?.length > 0, true);
  assert.equal(audit.payload.runtime.pendingInterrupt.kind, "player_choice");
  assert.equal(Array.isArray(audit.payload.namespaces), true);
  assert.equal(audit.payload.namespaces.length, 1);
  assert.equal(audit.payload.namespaces[0].checkpointNs, "");
  assert.equal(audit.payload.namespaces[0].kind, "root");
  assert.equal(audit.payload.namespaces[0].depth, 0);
  assert.equal(Array.isArray(audit.payload.checkpoints), true);
  assert.equal(audit.payload.checkpoints.length > 0, true);
  assert.equal(audit.payload.checkpoints[0].checkpointId.length > 0, true);
  assert.equal(audit.payload.checkpoints[0].createdAt.length > 0, true);
  assert.equal(typeof audit.payload.checkpoints[0].source, "string");
  assert.equal(typeof audit.payload.checkpoints[0].channelValues, "object");
  assert.equal(Array.isArray(audit.payload.checkpoints[0].pendingWrites), true);
  assert.equal(
    audit.payload.checkpointing.latestCheckpointId,
    audit.payload.checkpoints[0].checkpointId,
  );
  assert.equal(audit.payload.checkpointing.truncated, false);
  assertCheckpointChain(audit.payload.checkpoints, "");

  if (audit.payload.checkpoints.length > 1) {
    const olderWindow = await requestJson(app, {
      method: "GET",
      url:
        `/v1/investigations/${sessionId}/runtime?beforeCheckpointId=` +
        encodeURIComponent(audit.payload.checkpoints[0].checkpointId) +
        "&limit=1",
    });

    assert.equal(olderWindow.statusCode, 200);
    assert.equal(
      olderWindow.payload.checkpointing.beforeCheckpointId,
      audit.payload.checkpoints[0].checkpointId,
    );
    assert.equal(olderWindow.payload.checkpoints.length, 1);
    assert.equal(
      olderWindow.payload.checkpoints[0].checkpointId,
      audit.payload.checkpoints[1].checkpointId,
    );
    assert.equal(olderWindow.payload.checkpoints[0].checkpointNs, "");
  }
}

export async function assertRuntimeAuditWorkerTelemetry(app, expectedBackend) {
  const created = await requestJson(app, {
    method: "POST",
    url: "/v1/investigations",
    payload: {
      caseId: "la-noche-del-medano",
    },
  });

  const sessionId = created.payload.session.id;
  const offTopic = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/messages`,
    payload: {
      characterId: "vera-salcedo",
      content: "Como jugo Boca anoche?",
    },
  });

  assert.equal(offTopic.statusCode, 201);
  assert.equal(offTopic.payload.session.messages.at(-2).metadata?.offTopic, true);

  const onTopic = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/messages`,
    payload: {
      characterId: "celeste-ibarra",
      content: "Necesito revisar medanos, bosque, casilla y posible cautiverio en la zona sur.",
    },
  });

  assert.equal(onTopic.statusCode, 201);

  const audit = await requestJson(app, {
    method: "GET",
    url: `/v1/investigations/${sessionId}/runtime`,
  });

  assert.equal(audit.statusCode, 200);
  assert.equal(audit.payload.checkpointing.backend, expectedBackend);
  assert.equal(audit.payload.workerTelemetry.checkpointNs, "");
  assert.equal(audit.payload.workerTelemetry.runCount >= 2, true);
  assert.equal(audit.payload.workerTelemetry.completedRunCount >= 2, true);
  assert.equal(audit.payload.workerTelemetry.workerCallCount >= 1, true);
  assert.equal(audit.payload.workerTelemetry.workerSkippedCount >= 1, true);
  assert.equal(audit.payload.workerTelemetry.multiWorkerRunCount, 0);
  assert.equal(audit.payload.workerTelemetry.maxWorkerCallCount, 1);
  assert.equal(audit.payload.workerTelemetry.recommendedStrategy, "gather_more_data");
  assert.equal(audit.payload.workerTelemetry.recommendedStrategyConfidence, "low");
  assert.equal(
    typeof audit.payload.workerTelemetry.recommendedStrategyReason,
    "string",
  );
  assert.equal(Array.isArray(audit.payload.workerTelemetry.sceneMetrics), true);
  assert.equal(Array.isArray(audit.payload.workerTelemetry.recentRuns), true);
  assert.equal(audit.payload.workerTelemetry.recentRuns.length > 0, true);
  assert.equal(
    audit.payload.workerTelemetry.recentRuns.some((run) => run.workerSkipped),
    true,
  );
  assert.equal(
    audit.payload.workerTelemetry.recentRuns.some((run) => run.workerCallCount >= 1),
    true,
  );

  const briefingMetric = audit.payload.workerTelemetry.sceneMetrics.find(
    (metric) => metric.sceneKind === "briefing",
  );
  const interrogationMetric = audit.payload.workerTelemetry.sceneMetrics.find(
    (metric) => metric.sceneKind === "interrogation",
  );

  assert.ok(briefingMetric);
  assert.ok(interrogationMetric);
  assert.equal(briefingMetric.workerSkippedCount >= 1, true);
  assert.equal(briefingMetric.recommendedStrategy, "gather_more_data");
  assert.equal(briefingMetric.averageWorkerCallCount, 0);
  assert.equal(briefingMetric.workerSelectionRate, 0);
  assert.equal(interrogationMetric.workerCallCount >= 1, true);
  assert.equal(interrogationMetric.maxWorkerCallCount, 1);
  assert.equal(interrogationMetric.recommendedStrategy, "gather_more_data");
  assert.equal(interrogationMetric.averageWorkerCallCount >= 1, true);
  assert.equal(interrogationMetric.workerSelectionRate > 0, true);
}

export async function assertRuntimeAuditCaseTelemetry(app, expectedBackend) {
  const sessionIds = [];

  for (let index = 0; index < 3; index += 1) {
    const created = await requestJson(app, {
      method: "POST",
      url: "/v1/investigations",
      payload: {
        caseId: "la-noche-del-medano",
      },
    });

    const sessionId = created.payload.session.id;
    sessionIds.push(sessionId);

    const onTopic = await requestJson(app, {
      method: "POST",
      url: `/v1/investigations/${sessionId}/messages`,
      payload: {
        characterId: "celeste-ibarra",
        content: "Necesito revisar medanos, bosque, casilla y posible cautiverio en la zona sur.",
      },
    });

    assert.equal(onTopic.statusCode, 201);
  }

  const currentSessionId = sessionIds.at(-1);

  assert.ok(currentSessionId);

  const audit = await requestJson(app, {
    method: "GET",
    url:
      `/v1/investigations/${currentSessionId}/runtime?includeCaseTelemetry=true&caseHistoryLimit=3`,
  });

  assert.equal(audit.statusCode, 200);
  assert.equal(audit.payload.checkpointing.backend, expectedBackend);
  assert.equal(audit.payload.workerTelemetry.recommendedStrategy, "gather_more_data");
  assert.ok(audit.payload.caseTelemetry);
  assert.equal(audit.payload.caseTelemetry.caseId, "la-noche-del-medano");
  assert.equal(audit.payload.caseTelemetry.sourceSessionId, currentSessionId);
  assert.equal(audit.payload.caseTelemetry.sessionCount, 3);
  assert.equal(audit.payload.caseTelemetry.includedSessionCount, 3);
  assert.equal(audit.payload.caseTelemetry.truncated, false);
  assert.equal(audit.payload.caseTelemetry.runCount >= 3, true);
  assert.equal(audit.payload.caseTelemetry.multiWorkerRunCount, 0);
  assert.equal(audit.payload.caseTelemetry.maxWorkerCallCount, 1);
  assert.equal(audit.payload.caseTelemetry.recommendedStrategy, "keep_single_step");
  assert.equal(audit.payload.caseTelemetry.recommendedStrategyConfidence, "medium");
  assert.equal(audit.payload.caseTelemetry.sessions.length, 3);
  assert.equal(
    audit.payload.caseTelemetry.sessions.some(
      (entry) => entry.sessionId === currentSessionId && entry.isCurrent,
    ),
    true,
  );

  const interrogationMetric = audit.payload.caseTelemetry.sceneMetrics.find(
    (metric) => metric.sceneKind === "interrogation",
  );

  assert.ok(interrogationMetric);
  assert.equal(interrogationMetric.sessionCount, 3);
  assert.equal(interrogationMetric.recommendedStrategy, "keep_single_step");
  assert.equal(interrogationMetric.recommendedStrategyConfidence, "medium");
}

export async function assertRuntimeCheckpointSelectionAndForks(app, expectedBackend) {
  const created = await requestJson(app, {
    method: "POST",
    url: "/v1/investigations",
    payload: {
      caseId: "la-noche-del-medano",
    },
  });

  const sessionId = created.payload.session.id;
  const firstUnlock = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/messages`,
    payload: {
      characterId: "celeste-ibarra",
      content: "Necesito revisar medanos, bosque, casilla y posible cautiverio en la zona sur.",
    },
  });

  assert.equal(firstUnlock.statusCode, 201);

  const interrupt = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/interrupts/player-choice`,
  });

  assert.equal(interrupt.statusCode, 201);

  const audit = await requestJson(app, {
    method: "GET",
    url: `/v1/investigations/${sessionId}/runtime`,
  });

  assert.equal(audit.statusCode, 200);
  assert.equal(audit.payload.checkpointing.checkpointNs, "");
  assert.equal(audit.payload.checkpoints.length > 0, true);
  assert.equal(audit.payload.checkpointing.truncated, false);
  assertCheckpointChain(audit.payload.checkpoints, "");

  const selectedCheckpoint =
    audit.payload.checkpoints.find(
      (checkpoint, index) => index > 0 && checkpoint.parentCheckpointId,
    ) ??
    audit.payload.checkpoints.find((checkpoint) => checkpoint.parentCheckpointId) ??
    audit.payload.checkpoints[0];
  const selectedCheckpointIndex = audit.payload.checkpoints.findIndex(
    (checkpoint) => checkpoint.checkpointId === selectedCheckpoint.checkpointId,
  );

  assert.ok(selectedCheckpoint);
  assert.equal(selectedCheckpointIndex >= 0, true);

  if (selectedCheckpointIndex > 0) {
    assert.notEqual(
      selectedCheckpoint.checkpointId,
      audit.payload.checkpointing.latestCheckpointId,
    );
  }

  const selectedAudit = await requestJson(app, {
    method: "GET",
    url:
      `/v1/investigations/${sessionId}/runtime?checkpointId=` +
      encodeURIComponent(selectedCheckpoint.checkpointId),
  });

  assert.equal(selectedAudit.statusCode, 200);
  assert.equal(
    selectedAudit.payload.checkpointing.selectedCheckpointId,
    selectedCheckpoint.checkpointId,
  );
  assert.equal(
    selectedAudit.payload.selectedSnapshot.checkpointId,
    selectedCheckpoint.checkpointId,
  );
  assert.equal(
    selectedAudit.payload.selectedSnapshot.checkpointNs,
    selectedCheckpoint.checkpointNs,
  );
  assert.equal(
    selectedAudit.payload.selectedSnapshot.parentCheckpointId ?? null,
    selectedCheckpoint.parentCheckpointId ?? null,
  );
  assert.deepEqual(
    selectedAudit.payload.selectedSnapshot.runtime,
    selectedAudit.payload.selectedSnapshot.session.runtime,
  );
  assert.equal(Array.isArray(selectedAudit.payload.selectedSnapshot.next), true);
  assert.equal(Array.isArray(selectedAudit.payload.selectedSnapshot.tasks), true);

  const sourceLineage = audit.payload.checkpoints.slice(selectedCheckpointIndex);

  if (selectedCheckpoint.source) {
    const filteredBySource = await requestJson(app, {
      method: "GET",
      url:
        `/v1/investigations/${sessionId}/runtime?source=` +
        encodeURIComponent(selectedCheckpoint.source),
    });

    assert.equal(filteredBySource.statusCode, 200);
    assert.equal(filteredBySource.payload.checkpoints.length > 0, true);
    assert.equal(
      filteredBySource.payload.checkpoints.every(
        (checkpoint) => checkpoint.source === selectedCheckpoint.source,
      ),
      true,
    );
  }

  if (typeof selectedCheckpoint.step === "number") {
    const filteredByStep = await requestJson(app, {
      method: "GET",
      url:
        `/v1/investigations/${sessionId}/runtime?step=` +
        encodeURIComponent(String(selectedCheckpoint.step)),
    });

    assert.equal(filteredByStep.statusCode, 200);
    assert.equal(filteredByStep.payload.checkpoints.length > 0, true);
    assert.equal(
      filteredByStep.payload.checkpoints.every(
        (checkpoint) => checkpoint.step === selectedCheckpoint.step,
      ),
      true,
    );
  }

  const forked = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/runtime/forks`,
    payload: {
      checkpointId: selectedCheckpoint.checkpointId,
    },
  });

  assert.equal(forked.statusCode, 201);
  assert.equal(forked.payload.sessionId, sessionId);
  assert.equal(forked.payload.caseId, "la-noche-del-medano");
  assert.equal(forked.payload.fork.sourceCheckpointId, selectedCheckpoint.checkpointId);
  assert.equal(forked.payload.fork.sourceCheckpointNs, "");
  assert.match(forked.payload.fork.checkpointNs, /^fork:/);
  assert.equal(forked.payload.fork.checkpointCount > 0, true);
  assert.equal(forked.payload.fork.checkpointCount, sourceLineage.length);
  assert.equal(
    forked.payload.snapshot.checkpointNs,
    forked.payload.fork.checkpointNs,
  );
  assert.equal(
    forked.payload.snapshot.checkpointId,
    forked.payload.fork.latestCheckpointId,
  );
  assert.equal(
    forked.payload.snapshot.checkpointId,
    selectedCheckpoint.checkpointId,
  );
  assert.equal(
    forked.payload.snapshot.runtime.threadId,
    sessionId,
  );
  assert.deepEqual(
    stripSnapshotNamespace(forked.payload.snapshot),
    stripSnapshotNamespace(selectedAudit.payload.selectedSnapshot),
  );

  const forkAudit = await requestJson(app, {
    method: "GET",
    url:
      `/v1/investigations/${sessionId}/runtime?checkpointNs=` +
      encodeURIComponent(forked.payload.fork.checkpointNs),
  });

  assert.equal(forkAudit.statusCode, 200);
  assert.equal(forkAudit.payload.checkpointing.backend, expectedBackend);
  assert.equal(
    forkAudit.payload.checkpointing.checkpointNs,
    forked.payload.fork.checkpointNs,
  );
  assert.equal(
    forkAudit.payload.checkpointing.checkpointCount,
    forked.payload.fork.checkpointCount,
  );
  assert.equal(
    forkAudit.payload.checkpointing.latestCheckpointId,
    forked.payload.fork.latestCheckpointId,
  );
  assert.deepEqual(
    forkAudit.payload.runtime,
    forked.payload.snapshot.runtime,
  );
  assert.equal(
    forkAudit.payload.checkpoints.every(
      (checkpoint) => checkpoint.checkpointNs === forked.payload.fork.checkpointNs,
    ),
    true,
  );
  assertCheckpointChain(forkAudit.payload.checkpoints, forked.payload.fork.checkpointNs);
  assert.deepEqual(
    forkAudit.payload.checkpoints.map(stripCheckpointNamespace),
    sourceLineage.map(stripCheckpointNamespace),
  );

  const forkSelectedAudit = await requestJson(app, {
    method: "GET",
    url:
      `/v1/investigations/${sessionId}/runtime?checkpointNs=` +
      encodeURIComponent(forked.payload.fork.checkpointNs) +
      "&checkpointId=" +
      encodeURIComponent(selectedCheckpoint.checkpointId),
  });

  assert.equal(forkSelectedAudit.statusCode, 200);
  assert.deepEqual(
    stripSnapshotNamespace(forkSelectedAudit.payload.selectedSnapshot),
    stripSnapshotNamespace(forked.payload.snapshot),
  );

  const rootAuditAfterFork = await requestJson(app, {
    method: "GET",
    url: `/v1/investigations/${sessionId}/runtime`,
  });

  assert.equal(rootAuditAfterFork.statusCode, 200);
  assert.equal(rootAuditAfterFork.payload.checkpointing.checkpointNs, "");
  assert.equal(
    rootAuditAfterFork.payload.checkpointing.latestCheckpointId,
    audit.payload.checkpointing.latestCheckpointId,
  );
  assert.deepEqual(rootAuditAfterFork.payload.runtime, audit.payload.runtime);
  assert.deepEqual(rootAuditAfterFork.payload.checkpoints, audit.payload.checkpoints);
}

export async function assertRuntimeForkReplay(app, expectedBackend) {
  const created = await requestJson(app, {
    method: "POST",
    url: "/v1/investigations",
    payload: {
      caseId: "la-noche-del-medano",
    },
  });

  const sessionId = created.payload.session.id;
  const firstUnlock = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/messages`,
    payload: {
      characterId: "celeste-ibarra",
      content: "Necesito revisar medanos, bosque, casilla y posible cautiverio en la zona sur.",
    },
  });

  assert.equal(firstUnlock.statusCode, 201);

  const interrupt = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/interrupts/player-choice`,
  });

  assert.equal(interrupt.statusCode, 201);

  const rootAudit = await requestJson(app, {
    method: "GET",
    url: `/v1/investigations/${sessionId}/runtime`,
  });

  assert.equal(rootAudit.statusCode, 200);
  assert.equal("replay" in rootAudit.payload, false);

  const selectedCheckpoint =
    rootAudit.payload.checkpoints.find(
      (checkpoint, index) => index > 0 && checkpoint.parentCheckpointId,
    ) ??
    rootAudit.payload.checkpoints.find((checkpoint) => checkpoint.parentCheckpointId) ??
    rootAudit.payload.checkpoints[0];
  const selectedCheckpointIndex = rootAudit.payload.checkpoints.findIndex(
    (checkpoint) => checkpoint.checkpointId === selectedCheckpoint.checkpointId,
  );
  const sourceLineage = rootAudit.payload.checkpoints.slice(selectedCheckpointIndex);
  const replayStartCheckpointId = sourceLineage.at(-1)?.checkpointId;

  assert.ok(selectedCheckpoint);
  assert.equal(selectedCheckpointIndex >= 0, true);
  assert.equal(sourceLineage.length >= 2, true);
  assert.ok(replayStartCheckpointId);

  const forked = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/runtime/forks`,
    payload: {
      checkpointId: selectedCheckpoint.checkpointId,
    },
  });

  assert.equal(forked.statusCode, 201);

  const forkAudit = await requestJson(app, {
    method: "GET",
    url:
      `/v1/investigations/${sessionId}/runtime?checkpointNs=` +
      encodeURIComponent(forked.payload.fork.checkpointNs),
  });

  assert.equal(forkAudit.statusCode, 200);
  assert.equal(forkAudit.payload.checkpointing.backend, expectedBackend);
  assert.equal(forkAudit.payload.replay.checkpointNs, forked.payload.fork.checkpointNs);
  assert.deepEqual(
    forkAudit.payload.replay.checkpointIds,
    [...sourceLineage].reverse().map((checkpoint) => checkpoint.checkpointId),
  );
  assert.equal(forkAudit.payload.replay.startCheckpointId, replayStartCheckpointId);
  assert.equal(
    forkAudit.payload.replay.latestCheckpointId,
    forked.payload.fork.latestCheckpointId,
  );
  assert.equal(
    forkAudit.payload.replay.currentCheckpointId,
    forked.payload.fork.latestCheckpointId,
  );
  assert.equal(forkAudit.payload.replay.totalCheckpoints, sourceLineage.length);
  assert.equal(
    forkAudit.payload.replay.currentIndex,
    forkAudit.payload.replay.totalCheckpoints - 1,
  );
  assert.equal(
    forkAudit.payload.replay.previousCheckpointId,
    sourceLineage[1]?.checkpointId,
  );
  assert.equal("nextCheckpointId" in forkAudit.payload.replay, false);

  const replayStart = await requestJson(app, {
    method: "GET",
    url:
      `/v1/investigations/${sessionId}/runtime?checkpointNs=` +
      encodeURIComponent(forked.payload.fork.checkpointNs) +
      "&checkpointId=" +
      encodeURIComponent(replayStartCheckpointId),
  });

  assert.equal(replayStart.statusCode, 200);
  assert.equal(replayStart.payload.selectedSnapshot.checkpointId, replayStartCheckpointId);
  assert.equal(replayStart.payload.replay.currentCheckpointId, replayStartCheckpointId);
  assert.equal(replayStart.payload.replay.currentIndex, 0);
  assert.equal("previousCheckpointId" in replayStart.payload.replay, false);
  assert.equal(
    replayStart.payload.replay.nextCheckpointId,
    sourceLineage.at(-2)?.checkpointId,
  );

  const replayNextCheckpointId = replayStart.payload.replay.nextCheckpointId;

  assert.ok(replayNextCheckpointId);

  const replayNext = await requestJson(app, {
    method: "GET",
    url:
      `/v1/investigations/${sessionId}/runtime?checkpointNs=` +
      encodeURIComponent(forked.payload.fork.checkpointNs) +
      "&checkpointId=" +
      encodeURIComponent(replayNextCheckpointId) +
      "&compareToCheckpointNs=" +
      encodeURIComponent(forked.payload.fork.checkpointNs) +
      "&compareToCheckpointId=" +
      encodeURIComponent(replayStartCheckpointId),
  });

  assert.equal(replayNext.statusCode, 200);
  assert.equal(replayNext.payload.selectedSnapshot.checkpointId, replayNextCheckpointId);
  assert.equal(replayNext.payload.replay.currentCheckpointId, replayNextCheckpointId);
  assert.equal(replayNext.payload.replay.currentIndex, 1);
  assert.equal(replayNext.payload.replay.previousCheckpointId, replayStartCheckpointId);
  assert.equal(
    replayNext.payload.comparison.selectedCheckpointNs,
    forked.payload.fork.checkpointNs,
  );
  assert.equal(
    replayNext.payload.comparison.compareToCheckpointNs,
    forked.payload.fork.checkpointNs,
  );
  assert.equal(
    replayNext.payload.comparison.compareToCheckpointId,
    replayStartCheckpointId,
  );
}

export async function assertRuntimeChainedForkNamespaces(app, expectedBackend) {
  const created = await requestJson(app, {
    method: "POST",
    url: "/v1/investigations",
    payload: {
      caseId: "la-noche-del-medano",
    },
  });

  const sessionId = created.payload.session.id;
  const firstUnlock = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/messages`,
    payload: {
      characterId: "celeste-ibarra",
      content: "Necesito revisar medanos, bosque, casilla y posible cautiverio en la zona sur.",
    },
  });

  assert.equal(firstUnlock.statusCode, 201);

  const interrupt = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/interrupts/player-choice`,
  });

  assert.equal(interrupt.statusCode, 201);

  const rootAudit = await requestJson(app, {
    method: "GET",
    url: `/v1/investigations/${sessionId}/runtime`,
  });

  assert.equal(rootAudit.statusCode, 200);
  assert.equal(rootAudit.payload.namespaces.length, 1);

  const selectedCheckpoint =
    rootAudit.payload.checkpoints.find(
      (checkpoint, index) => index > 0 && checkpoint.parentCheckpointId,
    ) ??
    rootAudit.payload.checkpoints.find((checkpoint) => checkpoint.parentCheckpointId) ??
    rootAudit.payload.checkpoints[0];

  assert.ok(selectedCheckpoint);

  const firstFork = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/runtime/forks`,
    payload: {
      checkpointId: selectedCheckpoint.checkpointId,
    },
  });

  assert.equal(firstFork.statusCode, 201);

  const firstForkAudit = await requestJson(app, {
    method: "GET",
    url:
      `/v1/investigations/${sessionId}/runtime?checkpointNs=` +
      encodeURIComponent(firstFork.payload.fork.checkpointNs),
  });

  assert.equal(firstForkAudit.statusCode, 200);
  assert.equal(firstForkAudit.payload.checkpointing.backend, expectedBackend);
  assert.equal(firstForkAudit.payload.namespaces.length, 2);

  const firstForkNamespace = firstForkAudit.payload.namespaces.find(
    (namespace) => namespace.checkpointNs === firstFork.payload.fork.checkpointNs,
  );

  assert.ok(firstForkNamespace);
  assert.equal(firstForkNamespace.kind, "fork");
  assert.equal(firstForkNamespace.depth, 1);
  assert.equal(firstForkNamespace.sourceCheckpointNs, "");
  assert.equal(firstForkNamespace.sourceCheckpointId, selectedCheckpoint.checkpointId);

  const secondForkCheckpointId =
    firstForkAudit.payload.replay.previousCheckpointId ??
    firstForkAudit.payload.replay.startCheckpointId;

  assert.ok(secondForkCheckpointId);

  const secondFork = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/runtime/forks`,
    payload: {
      checkpointId: secondForkCheckpointId,
      sourceCheckpointNs: firstFork.payload.fork.checkpointNs,
    },
  });

  assert.equal(secondFork.statusCode, 201);

  const secondForkAudit = await requestJson(app, {
    method: "GET",
    url:
      `/v1/investigations/${sessionId}/runtime?checkpointNs=` +
      encodeURIComponent(secondFork.payload.fork.checkpointNs),
  });

  assert.equal(secondForkAudit.statusCode, 200);
  assert.equal(secondForkAudit.payload.checkpointing.backend, expectedBackend);
  assert.equal(secondForkAudit.payload.namespaces.length, 3);

  const rootNamespace = secondForkAudit.payload.namespaces.find(
    (namespace) => namespace.checkpointNs === "",
  );
  const chainedParentNamespace = secondForkAudit.payload.namespaces.find(
    (namespace) => namespace.checkpointNs === firstFork.payload.fork.checkpointNs,
  );
  const chainedChildNamespace = secondForkAudit.payload.namespaces.find(
    (namespace) => namespace.checkpointNs === secondFork.payload.fork.checkpointNs,
  );

  assert.ok(rootNamespace);
  assert.ok(chainedParentNamespace);
  assert.ok(chainedChildNamespace);
  assert.equal(rootNamespace.depth, 0);
  assert.equal(chainedParentNamespace.depth, 1);
  assert.equal(chainedChildNamespace.kind, "fork");
  assert.equal(chainedChildNamespace.depth, 2);
  assert.equal(
    chainedChildNamespace.sourceCheckpointNs,
    firstFork.payload.fork.checkpointNs,
  );
  assert.equal(
    chainedChildNamespace.sourceCheckpointId,
    secondForkCheckpointId,
  );
  assert.equal(
    secondForkAudit.payload.replay.checkpointNs,
    secondFork.payload.fork.checkpointNs,
  );
}

export async function assertRuntimeForkPruning(app, expectedBackend) {
  const created = await requestJson(app, {
    method: "POST",
    url: "/v1/investigations",
    payload: {
      caseId: "la-noche-del-medano",
    },
  });

  const sessionId = created.payload.session.id;
  const firstUnlock = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/messages`,
    payload: {
      characterId: "celeste-ibarra",
      content: "Necesito revisar medanos, bosque, casilla y posible cautiverio en la zona sur.",
    },
  });

  assert.equal(firstUnlock.statusCode, 201);

  const interrupt = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/interrupts/player-choice`,
  });

  assert.equal(interrupt.statusCode, 201);

  const rootAudit = await requestJson(app, {
    method: "GET",
    url: `/v1/investigations/${sessionId}/runtime`,
  });

  assert.equal(rootAudit.statusCode, 200);
  assert.equal(rootAudit.payload.checkpointing.backend, expectedBackend);

  const selectedCheckpoint =
    rootAudit.payload.checkpoints.find(
      (checkpoint, index) => index > 0 && checkpoint.parentCheckpointId,
    ) ??
    rootAudit.payload.checkpoints.find((checkpoint) => checkpoint.parentCheckpointId) ??
    rootAudit.payload.checkpoints[0];

  assert.ok(selectedCheckpoint);

  const firstFork = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/runtime/forks`,
    payload: {
      checkpointId: selectedCheckpoint.checkpointId,
    },
  });

  const secondFork = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/runtime/forks`,
    payload: {
      checkpointId: selectedCheckpoint.checkpointId,
    },
  });

  assert.equal(firstFork.statusCode, 201);
  assert.equal(secondFork.statusCode, 201);
  assert.notEqual(firstFork.payload.fork.checkpointNs, secondFork.payload.fork.checkpointNs);

  const prune = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/runtime/forks/prune`,
    payload: {
      keepCheckpointNs: [secondFork.payload.fork.checkpointNs],
    },
  });

  assert.equal(prune.statusCode, 201);
  assert.deepEqual(prune.payload.prunedCheckpointNs, [firstFork.payload.fork.checkpointNs]);
  assert.equal(prune.payload.namespaces.length, 2);
  assert.equal(
    prune.payload.namespaces.some((namespace) => namespace.checkpointNs === ""),
    true,
  );
  assert.equal(
    prune.payload.namespaces.some(
      (namespace) => namespace.checkpointNs === secondFork.payload.fork.checkpointNs,
    ),
    true,
  );
  assert.equal(
    prune.payload.namespaces.some(
      (namespace) => namespace.checkpointNs === firstFork.payload.fork.checkpointNs,
    ),
    false,
  );

  const rootAuditAfterPrune = await requestJson(app, {
    method: "GET",
    url: `/v1/investigations/${sessionId}/runtime`,
  });

  assert.equal(rootAuditAfterPrune.statusCode, 200);
  assert.equal(rootAuditAfterPrune.payload.checkpointing.backend, expectedBackend);
  assert.equal(rootAuditAfterPrune.payload.namespaces.length, 2);
  assert.equal(
    rootAuditAfterPrune.payload.namespaces.some(
      (namespace) => namespace.checkpointNs === firstFork.payload.fork.checkpointNs,
    ),
    false,
  );
  assert.equal(
    rootAuditAfterPrune.payload.namespaces.some(
      (namespace) => namespace.checkpointNs === secondFork.payload.fork.checkpointNs,
    ),
    true,
  );

  const keptForkAudit = await requestJson(app, {
    method: "GET",
    url:
      `/v1/investigations/${sessionId}/runtime?checkpointNs=` +
      encodeURIComponent(secondFork.payload.fork.checkpointNs),
  });

  assert.equal(keptForkAudit.statusCode, 200);
  assert.equal(
    keptForkAudit.payload.checkpointing.checkpointNs,
    secondFork.payload.fork.checkpointNs,
  );

  const prunedForkAudit = await requestJson(app, {
    method: "GET",
    url:
      `/v1/investigations/${sessionId}/runtime?checkpointNs=` +
      encodeURIComponent(firstFork.payload.fork.checkpointNs),
  });

  assert.equal(prunedForkAudit.statusCode, 400);
}

export async function assertRuntimeCheckpointComparison(app, expectedBackend) {
  const created = await requestJson(app, {
    method: "POST",
    url: "/v1/investigations",
    payload: {
      caseId: "la-noche-del-medano",
    },
  });

  const sessionId = created.payload.session.id;
  const firstUnlock = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/messages`,
    payload: {
      characterId: "celeste-ibarra",
      content: "Necesito revisar medanos, bosque, casilla y posible cautiverio en la zona sur.",
    },
  });

  assert.equal(firstUnlock.statusCode, 201);

  const interrupt = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/interrupts/player-choice`,
  });

  assert.equal(interrupt.statusCode, 201);

  const audit = await requestJson(app, {
    method: "GET",
    url: `/v1/investigations/${sessionId}/runtime`,
  });

  assert.equal(audit.statusCode, 200);

  const selectedCheckpoint =
    audit.payload.checkpoints.find(
      (checkpoint, index) => index > 0 && checkpoint.parentCheckpointId,
    ) ??
    audit.payload.checkpoints.find((checkpoint) => checkpoint.parentCheckpointId) ??
    audit.payload.checkpoints[0];

  assert.ok(selectedCheckpoint);
  assert.ok(audit.payload.checkpointing.latestCheckpointId);

  const comparedAgainstRootLatest = await requestJson(app, {
    method: "GET",
    url:
      `/v1/investigations/${sessionId}/runtime?checkpointId=` +
      encodeURIComponent(selectedCheckpoint.checkpointId) +
      "&compareToCheckpointId=" +
      encodeURIComponent(audit.payload.checkpointing.latestCheckpointId),
  });

  assert.equal(comparedAgainstRootLatest.statusCode, 200);
  assert.equal(comparedAgainstRootLatest.payload.checkpointing.backend, expectedBackend);
  assert.equal(
    comparedAgainstRootLatest.payload.comparison.selectedCheckpointId,
    selectedCheckpoint.checkpointId,
  );
  assert.equal(
    comparedAgainstRootLatest.payload.comparison.compareToCheckpointId,
    audit.payload.checkpointing.latestCheckpointId,
  );
  assert.equal(
    comparedAgainstRootLatest.payload.comparison.selectedCheckpointNs,
    "",
  );
  assert.equal(
    comparedAgainstRootLatest.payload.comparison.compareToCheckpointNs,
    "",
  );
  assert.equal(
    comparedAgainstRootLatest.payload.comparison.summary.fieldChangeCount > 0,
    true,
  );
  assert.equal(
    comparedAgainstRootLatest.payload.comparison.summary.collectionChangeCount > 0,
    true,
  );
  assert.equal(
    comparedAgainstRootLatest.payload.comparison.fieldChanges.some(
      (change) =>
        change.path === "runtime.pendingInterrupt.kind" ||
        change.path === "values.playerChoiceStage",
    ),
    true,
  );
  assert.equal(
    comparedAgainstRootLatest.payload.comparison.collectionChanges.some(
      (change) =>
        change.path === "runtime.pendingInterrupt.choices" ||
        change.path === "snapshot.next",
    ),
    true,
  );

  const forked = await requestJson(app, {
    method: "POST",
    url: `/v1/investigations/${sessionId}/runtime/forks`,
    payload: {
      checkpointId: selectedCheckpoint.checkpointId,
    },
  });

  assert.equal(forked.statusCode, 201);

  const comparedAgainstForkLatest = await requestJson(app, {
    method: "GET",
    url:
      `/v1/investigations/${sessionId}/runtime?checkpointId=` +
      encodeURIComponent(selectedCheckpoint.checkpointId) +
      "&compareToCheckpointNs=" +
      encodeURIComponent(forked.payload.fork.checkpointNs),
  });

  assert.equal(comparedAgainstForkLatest.statusCode, 200);
  assert.equal(
    comparedAgainstForkLatest.payload.comparison.selectedCheckpointId,
    selectedCheckpoint.checkpointId,
  );
  assert.equal(
    comparedAgainstForkLatest.payload.comparison.compareToCheckpointNs,
    forked.payload.fork.checkpointNs,
  );
  assert.equal(
    comparedAgainstForkLatest.payload.comparison.compareToCheckpointId,
    forked.payload.fork.latestCheckpointId,
  );
  assert.equal(
    comparedAgainstForkLatest.payload.comparison.summary.fieldChangeCount,
    0,
  );
  assert.equal(
    comparedAgainstForkLatest.payload.comparison.summary.collectionChangeCount,
    0,
  );
  assert.equal(
    comparedAgainstForkLatest.payload.comparison.summary.messageDelta,
    0,
  );
  assert.equal(
    comparedAgainstForkLatest.payload.comparison.summary.turnDelta ?? 0,
    0,
  );
}

export async function assertRuntimeCheckpointsPersisted(databaseUrl, sessionId) {
  const pool = new Pool({
    connectionString: databaseUrl,
  });

  try {
    const checkpoints = await pool.query(
      `
        SELECT COUNT(*)::int AS count
        FROM investigation_runtime_checkpoints
        WHERE thread_id = $1
      `,
      [sessionId],
    );
    const writes = await pool.query(
      `
        SELECT COUNT(*)::int AS count
        FROM investigation_runtime_checkpoint_writes
        WHERE thread_id = $1
      `,
      [sessionId],
    );

    assert.equal((checkpoints.rows[0]?.count ?? 0) > 0, true);
    assert.equal((writes.rows[0]?.count ?? 0) > 0, true);
  } finally {
    await pool.end();
  }
}
