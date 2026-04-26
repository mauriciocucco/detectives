import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const validCaseFixture = JSON.parse(
  readFileSync(new URL("../cases/la-noche-del-medano.case.json", import.meta.url), "utf8"),
);

const { loadCaseDefinitionsFromDirectory, parseCaseDefinition } = await import("../dist/case-loader.js");
  const {
    createReplyRuntimeContext,
    getCaseDefinition,
    prepareMessageTurnForCase,
    prepareMessageTurn,
    resolveInvestigationRuntimeScene,
    sendMessage,
  startInvestigation,
  submitAccusationForCase,
} = await import("../dist/index.js");

const tests = [
  {
    name: "parseCaseDefinition accepts the shipped case fixture",
    run: () => {
      const parsed = parseCaseDefinition(validCaseFixture, "fixture");

      assert.equal(parsed.summary.id, "la-noche-del-medano");
      assert.equal(parsed.initialNotes.length, 1);
      assert.equal(parsed.openingMessage.length > 0, true);
      assert.equal(parsed.companionOpeningMessage?.length ? true : false, true);
      assert.deepEqual(parsed.suspectIds, [
        "malena-quiroga",
        "ezequiel-acosta",
        "nicolas-soria",
        "sergio-bardi",
      ]);
      assert.equal(parsed.accusationOutcomes.bySuspectId["nicolas-soria"]?.verdict, "correct");
      assert.equal(parsed.localReplyAddenda["celeste-ibarra"].includes("cautiverio"), true);
      assert.equal(parsed.offTopicRedirects["celeste-ibarra"].includes("horario"), true);
      assert.equal(parsed.characterRelationships["celeste-ibarra"]?.length > 0, true);
      assert.equal(parsed.characterDialoguePolicies["celeste-ibarra"]?.objectives.length > 0, true);
    },
  },
  {
    name: "parseCaseDefinition preserves evidence media metadata",
    run: () => {
      const enriched = structuredClone(validCaseFixture);
      enriched.evidence[0].media = {
        asset: {
          storageKey: "cases/la-noche-del-medano/pickup-camera-frame/source.svg",
          fileName: "pickup-camera-frame.svg",
          mediaType: "image/svg+xml",
          byteSize: 128,
        },
        derivatives: [
          {
            kind: "thumbnail",
          },
        ],
      };

      const parsed = parseCaseDefinition(enriched, "enriched");

      assert.equal(parsed.evidence[0].media?.status, "pending");
      assert.equal(
        parsed.evidence[0].media?.asset?.storageKey,
        "cases/la-noche-del-medano/pickup-camera-frame/source.svg",
      );
      assert.equal(parsed.evidence[0].media?.asset?.source, "catalog");
      assert.equal(parsed.evidence[0].media?.derivatives[0]?.status, "pending");
    },
  },
  {
    name: "parseCaseDefinition accepts playable evidence content",
    run: () => {
      const enriched = structuredClone(validCaseFixture);
      enriched.evidence[0].content = {
        format: "technical_report",
        body: "Fotograma analizado.",
        observations: ["La camioneta sale por acceso lateral."],
        contradictions: ["El horario no coincide con el relato."],
        relatedCharacterIds: ["celeste-ibarra"],
        relatedEvidenceIds: ["last-phone-ping"],
      };

      const parsed = parseCaseDefinition(enriched, "enriched");

      assert.equal(parsed.evidence[0].content?.format, "technical_report");
      assert.equal(parsed.evidence[0].content?.observations?.length, 1);
      assert.deepEqual(parsed.evidence[0].content?.relatedEvidenceIds, ["last-phone-ping"]);
    },
  },
  {
    name: "parseCaseDefinition rejects evidence content references to unknown characters",
    run: () => {
      const broken = structuredClone(validCaseFixture);
      broken.evidence[0].content = {
        format: "plain_text",
        body: "Dato roto.",
        relatedCharacterIds: ["nadie"],
      };

      assert.throws(
        () => parseCaseDefinition(broken, "broken"),
        /evidence "pickup-camera-frame" content references unknown character "nadie"/i,
      );
    },
  },
  {
    name: "parseCaseDefinition accepts keyword unlock triggers with required evidence",
    run: () => {
      const enriched = structuredClone(validCaseFixture);
      enriched.rules[0].trigger = {
        type: "keyword",
        characterId: "malena-quiroga",
        anyKeywords: ["llaves"],
        allKeywords: ["tablero"],
        requiredEvidenceIds: ["pickup-camera-frame"],
      };

      const parsed = parseCaseDefinition(enriched, "enriched");

      assert.equal(parsed.rules[0].trigger?.type, "keyword");
      assert.deepEqual(parsed.rules[0].trigger?.requiredEvidenceIds, ["pickup-camera-frame"]);
    },
  },
  {
    name: "parseCaseDefinition rejects unknown initial character ids",
    run: () => {
      const broken = structuredClone(validCaseFixture);
      broken.initialCharacterIds = ["fantasma"];

      assert.throws(
        () => parseCaseDefinition(broken, "broken"),
        /initial character "fantasma" does not exist/i,
      );
    },
  },
  {
    name: "parseCaseDefinition rejects prompt instructions for unknown characters",
    run: () => {
      const broken = structuredClone(validCaseFixture);
      broken.promptProfile.characterInstructions["nadie"] = "No deberia existir";

      assert.throws(
        () => parseCaseDefinition(broken, "broken"),
        /prompt profile references unknown character "nadie"/i,
      );
    },
  },
  {
    name: "parseCaseDefinition rejects off-topic redirects for unknown characters",
    run: () => {
      const broken = structuredClone(validCaseFixture);
      broken.offTopicRedirects["nadie"] = "No deberia existir";

      assert.throws(
        () => parseCaseDefinition(broken, "broken"),
        /off-topic redirect references unknown character "nadie"/i,
      );
    },
  },
  {
    name: "parseCaseDefinition rejects relationships for unknown characters",
    run: () => {
      const broken = structuredClone(validCaseFixture);
      broken.characterRelationships["nadie"] = [
        {
          targetCharacterId: "celeste-ibarra",
          summary: "No deberia existir",
          attitude: "rara",
          disclosureLevel: "hint",
          investigationUse: "No deberia existir",
        },
      ];

      assert.throws(
        () => parseCaseDefinition(broken, "broken"),
        /character relationships reference unknown character "nadie"/i,
      );
    },
  },
  {
    name: "parseCaseDefinition rejects relationships that target unknown characters",
    run: () => {
      const broken = structuredClone(validCaseFixture);
      broken.characterRelationships["celeste-ibarra"][0].targetCharacterId = "fantasma";

      assert.throws(
        () => parseCaseDefinition(broken, "broken"),
        /relationship for "celeste-ibarra" references unknown character "fantasma"/i,
      );
    },
  },
  {
    name: "parseCaseDefinition rejects dialogue policies for unknown characters",
    run: () => {
      const broken = structuredClone(validCaseFixture);
      broken.characterDialoguePolicies["nadie"] = {
        objectives: ["No deberia existir"],
        allowedTopics: ["nada"],
        forbiddenTopics: ["todo"],
        deflectionTopics: ["algo"],
      };

      assert.throws(
        () => parseCaseDefinition(broken, "broken"),
        /character dialogue policy references unknown character "nadie"/i,
      );
    },
  },
  {
    name: "parseCaseDefinition rejects duplicate character ids",
    run: () => {
      const broken = structuredClone(validCaseFixture);
      broken.characters.push(structuredClone(broken.characters[0]));

      assert.throws(
        () => parseCaseDefinition(broken, "broken"),
        /characters: duplicate id "celeste-ibarra"/i,
      );
    },
  },
  {
    name: "parseCaseDefinition rejects duplicate evidence ids",
    run: () => {
      const broken = structuredClone(validCaseFixture);
      broken.evidence.push(structuredClone(broken.evidence[0]));

      assert.throws(
        () => parseCaseDefinition(broken, "broken"),
        /evidence: duplicate id "pickup-camera-frame"/i,
      );
    },
  },
  {
    name: "parseCaseDefinition rejects duplicate rule ids",
    run: () => {
      const broken = structuredClone(validCaseFixture);
      broken.rules.push(structuredClone(broken.rules[0]));

      assert.throws(
        () => parseCaseDefinition(broken, "broken"),
        /rules: duplicate id "malena-keys"/i,
      );
    },
  },
  {
    name: "parseCaseDefinition rejects accusation outcomes for non-suspects",
    run: () => {
      const broken = structuredClone(validCaseFixture);
      broken.accusationOutcomes.bySuspectId["celeste-ibarra"] = structuredClone(
        broken.accusationOutcomes.default,
      );

      assert.throws(
        () => parseCaseDefinition(broken, "broken"),
        /accusation outcome references non-suspect "celeste-ibarra"/i,
      );
    },
  },
  {
    name: "parseCaseDefinition rejects unsupported evidence kinds",
    run: () => {
      const broken = structuredClone(validCaseFixture);
      broken.evidence[0].kind = "hologram";

      assert.throws(
        () => parseCaseDefinition(broken, "broken"),
        /unsupported evidence kind "hologram"/i,
      );
    },
  },
  {
    name: "parseCaseDefinition rejects unsupported evidence media statuses",
    run: () => {
      const broken = structuredClone(validCaseFixture);
      broken.evidence[0].media = {
        status: "processing",
        derivatives: [],
      };

      assert.throws(
        () => parseCaseDefinition(broken, "broken"),
        /unsupported media status "processing"/i,
      );
    },
  },
  {
    name: "loadCaseDefinitionsFromDirectory returns shipped cases",
    run: () => {
      const loaded = loadCaseDefinitionsFromDirectory(
        fileURLToPath(new URL("../cases", import.meta.url)),
      );

      assert.equal(loaded.length >= 1, true);
      assert.equal(loaded.some((entry) => entry.summary.id === "la-noche-del-medano"), true);
    },
  },
  {
    name: "sendMessage honors keyword trigger required evidence gates",
    run: () => {
      const currentCase = structuredClone(getCaseDefinition("la-noche-del-medano"));
      const ruleIndex = currentCase.rules.findIndex((rule) => rule.id === "celeste-medanos");
      currentCase.rules[ruleIndex] = {
        ...currentCase.rules[ruleIndex],
        trigger: {
          type: "keyword",
          characterId: "celeste-ibarra",
          anyKeywords: ["medanos"],
          requiredEvidenceIds: ["sand-sample-report"],
        },
      };
      const bootstrap = startInvestigation("la-noche-del-medano");
      const prepared = prepareMessageTurnForCase(currentCase, bootstrap.session, {
        characterId: "celeste-ibarra",
        content: "Quiero hablar de medanos.",
      });

      assert.equal(prepared.systemEvents.length, 0);
      assert.equal(prepared.matchedRuleId, undefined);
    },
  },
  {
    name: "prepareMessageTurn keeps recent thread context scoped to the active character",
    run: () => {
      const bootstrap = startInvestigation("la-noche-del-medano");
      const afterCeleste = sendMessage(bootstrap.session, {
        characterId: "celeste-ibarra",
        content: "Necesito una reconstruccion verificable del cautiverio en medanos y esa casilla.",
      }).session;
      const afterNadia = sendMessage(afterCeleste, {
        characterId: "nadia-funes",
        content: "Necesito el audio y el mensaje de rescate.",
      }).session;
      const prepared = prepareMessageTurn(afterNadia, {
        characterId: "celeste-ibarra",
        content: "Vuelvo sobre el bosque y la casilla.",
      });

      assert.equal(prepared.replyRequest.recentThreadMessages.length > 0, true);
      assert.equal(
        prepared.replyRequest.recentThreadMessages.every(
          (message) => message.characterId === "celeste-ibarra",
        ),
        true,
      );
      assert.equal(
        prepared.replyRequest.recentThreadMessages.some(
          (message) => /audio y el mensaje de rescate/i.test(message.content),
        ),
        false,
      );
    },
  },
  {
    name: "startInvestigation adds the investigation companion as an initial contact",
    run: () => {
      const bootstrap = startInvestigation("la-noche-del-medano");

      assert.deepEqual(bootstrap.characters.map((entry) => entry.id), [
        "vera-salcedo",
        "celeste-ibarra",
      ]);
      assert.equal(bootstrap.session.messages.at(-1)?.characterId, "vera-salcedo");
      assert.match(bootstrap.session.messages.at(-1)?.content ?? "", /menos mal que llegaste/i);
    },
  },
  {
    name: "prepareMessageTurn gives the companion enough context to stress-test a theory",
    run: () => {
      const bootstrap = startInvestigation("la-noche-del-medano");
      const prepared = prepareMessageTurn(bootstrap.session, {
        characterId: "vera-salcedo",
        content: "Creo que la camioneta y los accesos apuntan a alguien interno.",
      });

      assert.equal(prepared.replyRequest.character.id, "vera-salcedo");
      assert.equal(prepared.replyRequest.runtimeContext.phase, "briefing");
      assert.equal(prepared.replyRequest.runtimeContext.currentSceneId, "scene-briefing");
      assert.match(prepared.replyRequest.fallbackResponse, /(hipotesis|intuicion|camioneta|accesos)/i);
    },
  },
  {
    name: "prepareMessageTurn previews explicit interrogation scene context for direct contacts",
    run: () => {
      const bootstrap = startInvestigation("la-noche-del-medano");
      const prepared = prepareMessageTurn(bootstrap.session, {
        characterId: "celeste-ibarra",
        content: "Necesito una reconstruccion verificable del cautiverio.",
      });

      assert.equal(prepared.replyRequest.runtimeContext.phase, "interrogation");
      assert.equal(
        prepared.replyRequest.runtimeContext.currentSceneId,
        "scene-interrogation:celeste-ibarra",
      );
      assert.equal(prepared.replyRequest.runtimeContext.scene.kind, "interrogation");
      assert.equal(prepared.replyRequest.runtimeContext.scene.focusCharacterIds[0], "celeste-ibarra");
    },
  },
  {
    name: "createReplyRuntimeContext keeps analysis scenes stable during synchronize",
    run: () => {
      const currentCase = getCaseDefinition("la-noche-del-medano");
      const bootstrap = startInvestigation("la-noche-del-medano");
      const session = {
        ...bootstrap.session,
        status: "partial",
        runtime: {
          ...bootstrap.session.runtime,
          phase: "analysis",
          turn: 4,
          currentSceneId: "scene-analysis",
          activeCharacterId: "celeste-ibarra",
        },
      };
      const runtimeContext = createReplyRuntimeContext(currentCase, session, "synchronize");

      assert.equal(runtimeContext.phase, "analysis");
      assert.equal(runtimeContext.currentSceneId, "scene-analysis");
      assert.equal("activeCharacterId" in runtimeContext, false);
    },
  },
  {
    name: "resolveInvestigationRuntimeScene rejects accusation scenes without enough evidence",
    run: () => {
      const currentCase = getCaseDefinition("la-noche-del-medano");
      const bootstrap = startInvestigation("la-noche-del-medano");

      assert.throws(
        () =>
          resolveInvestigationRuntimeScene(currentCase, bootstrap.session, {
            action: "player_choice",
            choice: {
              id: "choice-accusation",
              kind: "submit_accusation",
              label: "Probar una acusacion",
              rationale: "Todavia no deberia poder pasar.",
            },
          }),
        /cannot enter accusation/i,
      );
    },
  },
  {
    name: "submitAccusationForCase resolves partial outcomes from case data",
    run: () => {
      const currentCase = getCaseDefinition("la-noche-del-medano");
      const bootstrap = startInvestigation("la-noche-del-medano");
      const unlockedSession = sendMessage(bootstrap.session, {
        characterId: "celeste-ibarra",
        content: "Necesito revisar medanos, bosque y casilla para ordenar el cautiverio.",
      }).session;
      const result = submitAccusationForCase(
        currentCase,
        unlockedSession,
        "malena-quiroga",
        "Facilito accesos y horarios, pero no parece ser quien sostuvo el cautiverio.",
      );

      assert.equal(result.verdict, "partial");
      assert.equal(result.session.status, "partial");
      assert.deepEqual(result.unlockedCharacters.map((entry) => entry.id), ["nicolas-soria"]);
      assert.deepEqual(result.unlockedEvidence.map((entry) => entry.id), ["sand-sample-report"]);
    },
  },
  {
    name: "submitAccusationForCase rejects characters that are not suspects",
    run: () => {
      const currentCase = getCaseDefinition("la-noche-del-medano");
      const bootstrap = startInvestigation("la-noche-del-medano");

      assert.throws(
        () =>
          submitAccusationForCase(
            currentCase,
            bootstrap.session,
            "celeste-ibarra",
            "No deberia poder acusar a un contacto aliado.",
          ),
        /not accusable/i,
      );
    },
  },
];

let failed = false;

for (const { name, run } of tests) {
  try {
    run();
    console.log(`PASS ${name}`);
  } catch (error) {
    failed = true;
    console.error(`FAIL ${name}`);
    console.error(error);
  }
}

if (failed) {
  process.exitCode = 1;
}
