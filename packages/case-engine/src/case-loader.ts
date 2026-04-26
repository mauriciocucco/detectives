import { existsSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

import {
  AccusationOutcome,
  AccusationOutcomes,
  AccusationVerdict,
  CaseDefinition,
  CharacterDialoguePolicy,
  CharacterRelationship,
  CasePromptProfile,
  CaseSummary,
  CharacterSummary,
  EvidenceAsset,
  EvidenceAssetSource,
  EvidenceContent,
  EvidenceContentFormat,
  EvidenceDerivative,
  EvidenceDerivativeStatus,
  EvidenceKind,
  EvidenceMedia,
  EvidenceMediaStatus,
  EvidenceSummary,
  InvestigationStatus,
  RelationshipDisclosureLevel,
  UnlockRule,
  UnlockTrigger,
} from "@detectives/contracts";

export const CASE_FILE_SUFFIX = ".case.json";
const VALID_ACCUSATION_VERDICTS = new Set<AccusationVerdict>(["correct", "partial", "wrong"]);
const VALID_EVIDENCE_KINDS = new Set<EvidenceKind>(["document", "image", "audio", "video"]);
const VALID_EVIDENCE_MEDIA_STATUSES = new Set<EvidenceMediaStatus>([
  "missing",
  "pending",
  "ready",
  "failed",
]);
const VALID_EVIDENCE_DERIVATIVE_STATUSES = new Set<EvidenceDerivativeStatus>([
  "pending",
  "ready",
  "failed",
]);
const VALID_EVIDENCE_ASSET_SOURCES = new Set<EvidenceAssetSource>(["catalog", "ingested"]);
const VALID_EVIDENCE_CONTENT_FORMATS = new Set<EvidenceContentFormat>([
  "plain_text",
  "markdown",
  "transcript",
  "technical_report",
]);
const VALID_INVESTIGATION_STATUSES = new Set<InvestigationStatus>(["active", "partial", "solved"]);
const VALID_RELATIONSHIP_DISCLOSURE_LEVELS = new Set<RelationshipDisclosureLevel>([
  "avoid",
  "hint",
  "direct",
]);

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Invalid ${label}: expected a non-empty string.`);
  }

  return value;
}

function parseStringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    throw new Error(`Invalid ${label}: expected an array of strings.`);
  }

  return [...value];
}

function parseOptionalString(value: unknown, _label: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }

  return parseNonEmptyString(value, _label);
}

function parseStringRecord(value: unknown, label: string): Record<string, string> {
  if (!isObjectRecord(value) || Object.values(value).some((entry) => typeof entry !== "string")) {
    throw new Error(`Invalid ${label}: expected an object whose values are strings.`);
  }

  const parsed: Record<string, string> = {};

  for (const [key, entry] of Object.entries(value)) {
    parsed[key] = entry as string;
  }

  return parsed;
}

function parseOptionalStringRecord(value: unknown, label: string): Record<string, string> {
  if (value === undefined) {
    return {};
  }

  return parseStringRecord(value, label);
}

function parseCharacterRelationship(value: unknown, source: string): CharacterRelationship {
  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${source}: expected an object.`);
  }

  const disclosureLevel = parseNonEmptyString(value.disclosureLevel, `${source}.disclosureLevel`);

  if (!VALID_RELATIONSHIP_DISCLOSURE_LEVELS.has(disclosureLevel as RelationshipDisclosureLevel)) {
    throw new Error(
      `Invalid ${source}.disclosureLevel: unsupported disclosure level "${disclosureLevel}".`,
    );
  }

  return {
    targetCharacterId: parseNonEmptyString(value.targetCharacterId, `${source}.targetCharacterId`),
    summary: parseNonEmptyString(value.summary, `${source}.summary`),
    attitude: parseNonEmptyString(value.attitude, `${source}.attitude`),
    disclosureLevel: disclosureLevel as RelationshipDisclosureLevel,
    investigationUse: parseNonEmptyString(value.investigationUse, `${source}.investigationUse`),
  };
}

function parseCharacterRelationshipRecord(
  value: unknown,
  label: string,
): Record<string, CharacterRelationship[]> {
  if (value === undefined) {
    return {};
  }

  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${label}: expected an object.`);
  }

  return Object.fromEntries(
    Object.entries(value).map(([characterId, relationships]) => {
      if (!Array.isArray(relationships)) {
        throw new Error(`Invalid ${label}.${characterId}: expected an array.`);
      }

      return [
        characterId,
        relationships.map((entry, index) =>
          parseCharacterRelationship(entry, `${label}.${characterId}[${index}]`),
        ),
      ];
    }),
  );
}

function parseCharacterDialoguePolicy(value: unknown, source: string): CharacterDialoguePolicy {
  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${source}: expected an object.`);
  }

  return {
    objectives: parseStringArray(value.objectives, `${source}.objectives`),
    allowedTopics: parseStringArray(value.allowedTopics, `${source}.allowedTopics`),
    forbiddenTopics: parseStringArray(value.forbiddenTopics, `${source}.forbiddenTopics`),
    deflectionTopics: parseStringArray(value.deflectionTopics, `${source}.deflectionTopics`),
  };
}

function parseCharacterDialoguePolicyRecord(
  value: unknown,
  label: string,
): Record<string, CharacterDialoguePolicy> {
  if (value === undefined) {
    return {};
  }

  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${label}: expected an object.`);
  }

  return Object.fromEntries(
    Object.entries(value).map(([characterId, policy]) => [
      characterId,
      parseCharacterDialoguePolicy(policy, `${label}.${characterId}`),
    ]),
  );
}

function ensureUniqueEntityIds<T extends { id: string }>(items: T[], label: string): void {
  const seenIds = new Set<string>();

  for (const item of items) {
    if (seenIds.has(item.id)) {
      throw new Error(`Invalid ${label}: duplicate id "${item.id}".`);
    }

    seenIds.add(item.id);
  }
}

function parseCaseSummary(value: unknown, source: string): CaseSummary {
  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${source}.summary: expected an object.`);
  }

  return {
    id: parseNonEmptyString(value.id, `${source}.summary.id`),
    title: parseNonEmptyString(value.title, `${source}.summary.title`),
    premise: parseNonEmptyString(value.premise, `${source}.summary.premise`),
  };
}

function parseCharacterSummary(value: unknown, source: string): CharacterSummary {
  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${source}: expected an object.`);
  }

  const avatarUrl = typeof value.avatarUrl === "string" && value.avatarUrl.length > 0 ? value.avatarUrl : undefined;

  return {
    id: parseNonEmptyString(value.id, `${source}.id`),
    name: parseNonEmptyString(value.name, `${source}.name`),
    role: parseNonEmptyString(value.role, `${source}.role`),
    demeanor: parseNonEmptyString(value.demeanor, `${source}.demeanor`),
    voice: parseNonEmptyString(value.voice, `${source}.voice`),
    ...(avatarUrl !== undefined && { avatarUrl }),
  };
}

function parseEvidenceKind(value: unknown, source: string): EvidenceKind {
  const kind = parseNonEmptyString(value, source);

  if (!VALID_EVIDENCE_KINDS.has(kind as EvidenceKind)) {
    throw new Error(`Invalid ${source}: unsupported evidence kind "${kind}".`);
  }

  return kind as EvidenceKind;
}

function parseEvidenceMediaStatus(
  value: unknown,
  source: string,
  fallback: EvidenceMediaStatus,
): EvidenceMediaStatus {
  if (value === undefined) {
    return fallback;
  }

  const status = parseNonEmptyString(value, source);

  if (!VALID_EVIDENCE_MEDIA_STATUSES.has(status as EvidenceMediaStatus)) {
    throw new Error(`Invalid ${source}: unsupported media status "${status}".`);
  }

  return status as EvidenceMediaStatus;
}

function parseEvidenceDerivativeStatus(
  value: unknown,
  source: string,
  fallback: EvidenceDerivativeStatus,
): EvidenceDerivativeStatus {
  if (value === undefined) {
    return fallback;
  }

  const status = parseNonEmptyString(value, source);

  if (!VALID_EVIDENCE_DERIVATIVE_STATUSES.has(status as EvidenceDerivativeStatus)) {
    throw new Error(`Invalid ${source}: unsupported derivative status "${status}".`);
  }

  return status as EvidenceDerivativeStatus;
}

function parseEvidenceAssetSource(
  value: unknown,
  source: string,
  fallback: EvidenceAssetSource,
): EvidenceAssetSource {
  if (value === undefined) {
    return fallback;
  }

  const parsed = parseNonEmptyString(value, source);

  if (!VALID_EVIDENCE_ASSET_SOURCES.has(parsed as EvidenceAssetSource)) {
    throw new Error(`Invalid ${source}: unsupported asset source "${parsed}".`);
  }

  return parsed as EvidenceAssetSource;
}

function parseEvidenceAsset(value: unknown, source: string): EvidenceAsset {
  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${source}: expected an object.`);
  }

  const storageProvider = parseOptionalString(value.storageProvider, `${source}.storageProvider`);
  const checksumSha256 = parseOptionalString(value.checksumSha256, `${source}.checksumSha256`);
  const uploadedAt = parseOptionalString(value.uploadedAt, `${source}.uploadedAt`);
  const urlPath = parseOptionalString(value.urlPath, `${source}.urlPath`);

  return {
    ...(storageProvider ? { storageProvider } : {}),
    storageKey: parseNonEmptyString(value.storageKey, `${source}.storageKey`),
    fileName: parseNonEmptyString(value.fileName, `${source}.fileName`),
    mediaType: parseNonEmptyString(value.mediaType, `${source}.mediaType`),
    byteSize: Number.isInteger(value.byteSize) && Number(value.byteSize) >= 0
      ? Number(value.byteSize)
      : (() => {
          throw new Error(`Invalid ${source}.byteSize: expected a non-negative integer.`);
        })(),
    source: parseEvidenceAssetSource(value.source, `${source}.source`, "catalog"),
    ...(checksumSha256 ? { checksumSha256 } : {}),
    ...(uploadedAt ? { uploadedAt } : {}),
    ...(urlPath ? { urlPath } : {}),
  };
}

function parseEvidenceDerivative(value: unknown, source: string): EvidenceDerivative {
  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${source}: expected an object.`);
  }

  const asset = value.asset === undefined ? undefined : parseEvidenceAsset(value.asset, `${source}.asset`);
  const errorMessage = parseOptionalString(value.errorMessage, `${source}.errorMessage`);
  const updatedAt = parseOptionalString(value.updatedAt, `${source}.updatedAt`);

  return {
    kind: parseNonEmptyString(value.kind, `${source}.kind`),
    status: parseEvidenceDerivativeStatus(
      value.status,
      `${source}.status`,
      asset ? "ready" : "pending",
    ),
    ...(asset ? { asset } : {}),
    ...(errorMessage ? { errorMessage } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  };
}

function parseEvidenceMedia(value: unknown, source: string): EvidenceMedia {
  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${source}: expected an object.`);
  }

  const asset = value.asset === undefined ? undefined : parseEvidenceAsset(value.asset, `${source}.asset`);
  const derivatives = value.derivatives === undefined
    ? []
    : Array.isArray(value.derivatives)
      ? value.derivatives.map((entry, index) => parseEvidenceDerivative(entry, `${source}.derivatives[${index}]`))
      : (() => {
          throw new Error(`Invalid ${source}.derivatives: expected an array.`);
        })();

  const fallbackStatus: EvidenceMediaStatus = asset
    ? derivatives.some((entry) => entry.status === "pending")
      ? "pending"
      : "ready"
    : derivatives.length > 0
      ? "pending"
      : "missing";
  const updatedAt = parseOptionalString(value.updatedAt, `${source}.updatedAt`);

  return {
    status: parseEvidenceMediaStatus(value.status, `${source}.status`, fallbackStatus),
    ...(asset ? { asset } : {}),
    derivatives,
    ...(updatedAt ? { updatedAt } : {}),
  };
}

function parseEvidenceContent(value: unknown, source: string): EvidenceContent {
  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${source}: expected an object.`);
  }

  const format = parseNonEmptyString(value.format, `${source}.format`);

  if (!VALID_EVIDENCE_CONTENT_FORMATS.has(format as EvidenceContentFormat)) {
    throw new Error(
      `Invalid ${source}.format: unsupported evidence content format "${format}".`,
    );
  }

  return {
    format: format as EvidenceContentFormat,
    body: parseNonEmptyString(value.body, `${source}.body`),
    ...(value.observations === undefined
      ? {}
      : { observations: parseStringArray(value.observations, `${source}.observations`) }),
    ...(value.contradictions === undefined
      ? {}
      : { contradictions: parseStringArray(value.contradictions, `${source}.contradictions`) }),
    ...(value.relatedCharacterIds === undefined
      ? {}
      : {
          relatedCharacterIds: parseStringArray(
            value.relatedCharacterIds,
            `${source}.relatedCharacterIds`,
          ),
        }),
    ...(value.relatedEvidenceIds === undefined
      ? {}
      : {
          relatedEvidenceIds: parseStringArray(
            value.relatedEvidenceIds,
            `${source}.relatedEvidenceIds`,
          ),
        }),
  };
}

function parseEvidenceSummary(value: unknown, source: string): EvidenceSummary {
  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${source}: expected an object.`);
  }

  return {
    id: parseNonEmptyString(value.id, `${source}.id`),
    title: parseNonEmptyString(value.title, `${source}.title`),
    kind: parseEvidenceKind(value.kind, `${source}.kind`),
    description: parseNonEmptyString(value.description, `${source}.description`),
    location: parseNonEmptyString(value.location, `${source}.location`),
    ...(value.content === undefined
      ? {}
      : { content: parseEvidenceContent(value.content, `${source}.content`) }),
    ...(value.media === undefined ? {} : { media: parseEvidenceMedia(value.media, `${source}.media`) }),
  };
}

function parseUnlockTrigger(value: unknown, source: string): UnlockTrigger {
  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${source}: expected an object.`);
  }

  const type = parseNonEmptyString(value.type, `${source}.type`);

  if (type === "keyword") {
    return {
      type,
      characterId: parseNonEmptyString(value.characterId, `${source}.characterId`),
      anyKeywords:
        value.anyKeywords === undefined
          ? []
          : parseStringArray(value.anyKeywords, `${source}.anyKeywords`),
      ...(value.allKeywords === undefined
        ? {}
        : { allKeywords: parseStringArray(value.allKeywords, `${source}.allKeywords`) }),
      ...(value.requiredEvidenceIds === undefined
        ? {}
        : {
            requiredEvidenceIds: parseStringArray(
              value.requiredEvidenceIds,
              `${source}.requiredEvidenceIds`,
            ),
          }),
      ...(value.requiredFlags === undefined
        ? {}
        : { requiredFlags: parseStringArray(value.requiredFlags, `${source}.requiredFlags`) }),
    };
  }

  if (type === "evidence_reviewed") {
    return {
      type,
      evidenceId: parseNonEmptyString(value.evidenceId, `${source}.evidenceId`),
      ...(value.requiredFlags === undefined
        ? {}
        : { requiredFlags: parseStringArray(value.requiredFlags, `${source}.requiredFlags`) }),
    };
  }

  if (type === "accusation_partial") {
    return {
      type,
      suspectId: parseNonEmptyString(value.suspectId, `${source}.suspectId`),
      ...(value.requiredEvidenceIds === undefined
        ? {}
        : {
            requiredEvidenceIds: parseStringArray(
              value.requiredEvidenceIds,
              `${source}.requiredEvidenceIds`,
            ),
          }),
      ...(value.requiredFlags === undefined
        ? {}
        : { requiredFlags: parseStringArray(value.requiredFlags, `${source}.requiredFlags`) }),
    };
  }

  throw new Error(`Invalid ${source}.type: unsupported unlock trigger type "${type}".`);
}

function parseUnlockRule(value: unknown, source: string): UnlockRule {
  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${source}: expected an object.`);
  }

  const trigger = value.trigger === undefined ? undefined : parseUnlockTrigger(value.trigger, `${source}.trigger`);
  const characterId =
    value.characterId === undefined && trigger?.type === "keyword"
      ? trigger.characterId
      : parseNonEmptyString(value.characterId, `${source}.characterId`);
  const keywords =
    value.keywords === undefined && trigger?.type === "keyword"
      ? trigger.anyKeywords
      : parseStringArray(value.keywords, `${source}.keywords`);

  return {
    id: parseNonEmptyString(value.id, `${source}.id`),
    characterId,
    keywords,
    ...(trigger ? { trigger } : {}),
    unlockEvidenceIds: parseStringArray(value.unlockEvidenceIds, `${source}.unlockEvidenceIds`),
    unlockCharacterIds: parseStringArray(value.unlockCharacterIds, `${source}.unlockCharacterIds`),
    systemEvent: parseNonEmptyString(value.systemEvent, `${source}.systemEvent`),
    response: parseNonEmptyString(value.response, `${source}.response`),
  };
}

function parseCasePromptProfile(value: unknown, source: string): CasePromptProfile {
  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${source}: expected an object.`);
  }

  return {
    caseInstructions: parseStringArray(value.caseInstructions, `${source}.caseInstructions`),
    securityRules: parseStringArray(value.securityRules, `${source}.securityRules`),
    characterInstructions: parseStringRecord(
      value.characterInstructions,
      `${source}.characterInstructions`,
    ),
    refusalMessage: parseNonEmptyString(value.refusalMessage, `${source}.refusalMessage`),
  };
}

function parseAccusationVerdict(value: unknown, source: string): AccusationVerdict {
  const verdict = parseNonEmptyString(value, source);

  if (!VALID_ACCUSATION_VERDICTS.has(verdict as AccusationVerdict)) {
    throw new Error(`Invalid ${source}: unsupported accusation verdict "${verdict}".`);
  }

  return verdict as AccusationVerdict;
}

function parseInvestigationStatus(value: unknown, source: string): InvestigationStatus {
  const status = parseNonEmptyString(value, source);

  if (!VALID_INVESTIGATION_STATUSES.has(status as InvestigationStatus)) {
    throw new Error(`Invalid ${source}: unsupported investigation status "${status}".`);
  }

  return status as InvestigationStatus;
}

function parseAccusationOutcome(value: unknown, source: string): AccusationOutcome {
  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${source}: expected an object.`);
  }

  return {
    verdict: parseAccusationVerdict(value.verdict, `${source}.verdict`),
    status: parseInvestigationStatus(value.status, `${source}.status`),
    summary: parseNonEmptyString(value.summary, `${source}.summary`),
    note: parseNonEmptyString(value.note, `${source}.note`),
    unlockCharacterIds: parseStringArray(value.unlockCharacterIds, `${source}.unlockCharacterIds`),
    unlockEvidenceIds: parseStringArray(value.unlockEvidenceIds, `${source}.unlockEvidenceIds`),
  };
}

function parseAccusationOutcomes(value: unknown, source: string): AccusationOutcomes {
  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${source}: expected an object.`);
  }

  const bySuspectId = isObjectRecord(value.bySuspectId)
    ? Object.fromEntries(
        Object.entries(value.bySuspectId).map(([suspectId, outcome]) => [
          suspectId,
          parseAccusationOutcome(outcome, `${source}.bySuspectId.${suspectId}`),
        ]),
      )
    : (() => {
        throw new Error(`Invalid ${source}.bySuspectId: expected an object.`);
      })();

  return {
    default: parseAccusationOutcome(value.default, `${source}.default`),
    bySuspectId,
  };
}

function ensureKnownIds(caseDefinition: CaseDefinition, source: string): void {
  ensureUniqueEntityIds(caseDefinition.characters, `${source}.characters`);
  ensureUniqueEntityIds(caseDefinition.evidence, `${source}.evidence`);
  ensureUniqueEntityIds(caseDefinition.rules, `${source}.rules`);

  const characterIds = new Set(caseDefinition.characters.map((character) => character.id));
  const evidenceIds = new Set(caseDefinition.evidence.map((evidence) => evidence.id));

  for (const characterId of caseDefinition.initialCharacterIds) {
    if (!characterIds.has(characterId)) {
      throw new Error(`Invalid ${source}: initial character "${characterId}" does not exist.`);
    }
  }

  for (const evidenceId of caseDefinition.initialEvidenceIds) {
    if (!evidenceIds.has(evidenceId)) {
      throw new Error(`Invalid ${source}: initial evidence "${evidenceId}" does not exist.`);
    }
  }

  for (const evidence of caseDefinition.evidence) {
    for (const relatedCharacterId of evidence.content?.relatedCharacterIds ?? []) {
      if (!characterIds.has(relatedCharacterId)) {
        throw new Error(
          `Invalid ${source}: evidence "${evidence.id}" content references unknown character "${relatedCharacterId}".`,
        );
      }
    }

    for (const relatedEvidenceId of evidence.content?.relatedEvidenceIds ?? []) {
      if (!evidenceIds.has(relatedEvidenceId)) {
        throw new Error(
          `Invalid ${source}: evidence "${evidence.id}" content references unknown evidence "${relatedEvidenceId}".`,
        );
      }
    }
  }

  if (!characterIds.has(caseDefinition.culpritId)) {
    throw new Error(`Invalid ${source}: culprit "${caseDefinition.culpritId}" does not exist.`);
  }

  if (!characterIds.has(caseDefinition.accompliceId)) {
    throw new Error(`Invalid ${source}: accomplice "${caseDefinition.accompliceId}" does not exist.`);
  }

  for (const suspectId of caseDefinition.suspectIds) {
    if (!characterIds.has(suspectId)) {
      throw new Error(`Invalid ${source}: suspect "${suspectId}" does not exist.`);
    }
  }

  if (!caseDefinition.suspectIds.includes(caseDefinition.culpritId)) {
    throw new Error(`Invalid ${source}: culprit "${caseDefinition.culpritId}" must be listed in suspectIds.`);
  }

  if (!caseDefinition.suspectIds.includes(caseDefinition.accompliceId)) {
    throw new Error(`Invalid ${source}: accomplice "${caseDefinition.accompliceId}" must be listed in suspectIds.`);
  }

  for (const rule of caseDefinition.rules) {
    if (!characterIds.has(rule.characterId)) {
      throw new Error(`Invalid ${source}: rule "${rule.id}" references unknown character "${rule.characterId}".`);
    }

    if (rule.trigger?.type === "keyword") {
      if (!characterIds.has(rule.trigger.characterId)) {
        throw new Error(
          `Invalid ${source}: rule "${rule.id}" trigger references unknown character "${rule.trigger.characterId}".`,
        );
      }

      for (const requiredEvidenceId of rule.trigger.requiredEvidenceIds ?? []) {
        if (!evidenceIds.has(requiredEvidenceId)) {
          throw new Error(
            `Invalid ${source}: rule "${rule.id}" trigger requires unknown evidence "${requiredEvidenceId}".`,
          );
        }
      }
    }

    if (rule.trigger?.type === "evidence_reviewed" && !evidenceIds.has(rule.trigger.evidenceId)) {
      throw new Error(
        `Invalid ${source}: rule "${rule.id}" trigger references unknown evidence "${rule.trigger.evidenceId}".`,
      );
    }

    if (rule.trigger?.type === "accusation_partial") {
      if (!caseDefinition.suspectIds.includes(rule.trigger.suspectId)) {
        throw new Error(
          `Invalid ${source}: rule "${rule.id}" trigger references non-suspect "${rule.trigger.suspectId}".`,
        );
      }

      for (const requiredEvidenceId of rule.trigger.requiredEvidenceIds ?? []) {
        if (!evidenceIds.has(requiredEvidenceId)) {
          throw new Error(
            `Invalid ${source}: rule "${rule.id}" trigger requires unknown evidence "${requiredEvidenceId}".`,
          );
        }
      }
    }

    for (const unlockCharacterId of rule.unlockCharacterIds) {
      if (!characterIds.has(unlockCharacterId)) {
        throw new Error(
          `Invalid ${source}: rule "${rule.id}" unlocks unknown character "${unlockCharacterId}".`,
        );
      }
    }

    for (const unlockEvidenceId of rule.unlockEvidenceIds) {
      if (!evidenceIds.has(unlockEvidenceId)) {
        throw new Error(
          `Invalid ${source}: rule "${rule.id}" unlocks unknown evidence "${unlockEvidenceId}".`,
        );
      }
    }
  }

  for (const characterId of Object.keys(caseDefinition.defaultResponses)) {
    if (!characterIds.has(characterId)) {
      throw new Error(`Invalid ${source}: default response references unknown character "${characterId}".`);
    }
  }

  for (const characterId of Object.keys(caseDefinition.promptProfile.characterInstructions)) {
    if (!characterIds.has(characterId)) {
      throw new Error(`Invalid ${source}: prompt profile references unknown character "${characterId}".`);
    }
  }

  for (const characterId of Object.keys(caseDefinition.localReplyAddenda)) {
    if (!characterIds.has(characterId)) {
      throw new Error(`Invalid ${source}: local reply addendum references unknown character "${characterId}".`);
    }
  }

  for (const characterId of Object.keys(caseDefinition.offTopicRedirects)) {
    if (!characterIds.has(characterId)) {
      throw new Error(`Invalid ${source}: off-topic redirect references unknown character "${characterId}".`);
    }
  }

  for (const [characterId, relationships] of Object.entries(caseDefinition.characterRelationships)) {
    if (!characterIds.has(characterId)) {
      throw new Error(`Invalid ${source}: character relationships reference unknown character "${characterId}".`);
    }

    const seenTargets = new Set<string>();

    for (const relationship of relationships) {
      if (!characterIds.has(relationship.targetCharacterId)) {
        throw new Error(
          `Invalid ${source}: relationship for "${characterId}" references unknown character "${relationship.targetCharacterId}".`,
        );
      }

      if (relationship.targetCharacterId === characterId) {
        throw new Error(
          `Invalid ${source}: relationship for "${characterId}" cannot target itself.`,
        );
      }

      if (seenTargets.has(relationship.targetCharacterId)) {
        throw new Error(
          `Invalid ${source}: relationship for "${characterId}" duplicates target "${relationship.targetCharacterId}".`,
        );
      }

      seenTargets.add(relationship.targetCharacterId);
    }
  }

  for (const characterId of Object.keys(caseDefinition.characterDialoguePolicies)) {
    if (!characterIds.has(characterId)) {
      throw new Error(
        `Invalid ${source}: character dialogue policy references unknown character "${characterId}".`,
      );
    }
  }

  for (const [suspectId, outcome] of Object.entries(caseDefinition.accusationOutcomes.bySuspectId)) {
    if (!caseDefinition.suspectIds.includes(suspectId)) {
      throw new Error(`Invalid ${source}: accusation outcome references non-suspect "${suspectId}".`);
    }

    for (const unlockCharacterId of outcome.unlockCharacterIds) {
      if (!characterIds.has(unlockCharacterId)) {
        throw new Error(
          `Invalid ${source}: accusation outcome for "${suspectId}" unlocks unknown character "${unlockCharacterId}".`,
        );
      }
    }

    for (const unlockEvidenceId of outcome.unlockEvidenceIds) {
      if (!evidenceIds.has(unlockEvidenceId)) {
        throw new Error(
          `Invalid ${source}: accusation outcome for "${suspectId}" unlocks unknown evidence "${unlockEvidenceId}".`,
        );
      }
    }
  }

  for (const unlockCharacterId of caseDefinition.accusationOutcomes.default.unlockCharacterIds) {
    if (!characterIds.has(unlockCharacterId)) {
      throw new Error(
        `Invalid ${source}: default accusation outcome unlocks unknown character "${unlockCharacterId}".`,
      );
    }
  }

  for (const unlockEvidenceId of caseDefinition.accusationOutcomes.default.unlockEvidenceIds) {
    if (!evidenceIds.has(unlockEvidenceId)) {
      throw new Error(
        `Invalid ${source}: default accusation outcome unlocks unknown evidence "${unlockEvidenceId}".`,
      );
    }
  }
}

export function parseCaseDefinition(value: unknown, source: string): CaseDefinition {
  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${source}: expected an object.`);
  }

  const caseDefinition: CaseDefinition = {
    summary: parseCaseSummary(value.summary, `${source}.summary`),
    characters: Array.isArray(value.characters)
      ? value.characters.map((entry, index) => parseCharacterSummary(entry, `${source}.characters[${index}]`))
      : (() => {
          throw new Error(`Invalid ${source}.characters: expected an array.`);
        })(),
    evidence: Array.isArray(value.evidence)
      ? value.evidence.map((entry, index) => parseEvidenceSummary(entry, `${source}.evidence[${index}]`))
      : (() => {
          throw new Error(`Invalid ${source}.evidence: expected an array.`);
        })(),
    initialCharacterIds: parseStringArray(value.initialCharacterIds, `${source}.initialCharacterIds`),
    initialEvidenceIds: parseStringArray(value.initialEvidenceIds, `${source}.initialEvidenceIds`),
    culpritId: parseNonEmptyString(value.culpritId, `${source}.culpritId`),
    accompliceId: parseNonEmptyString(value.accompliceId, `${source}.accompliceId`),
    suspectIds: parseStringArray(value.suspectIds, `${source}.suspectIds`),
    rules: Array.isArray(value.rules)
      ? value.rules.map((entry, index) => parseUnlockRule(entry, `${source}.rules[${index}]`))
      : (() => {
          throw new Error(`Invalid ${source}.rules: expected an array.`);
        })(),
    defaultResponses: parseStringRecord(value.defaultResponses, `${source}.defaultResponses`),
    promptProfile: parseCasePromptProfile(value.promptProfile, `${source}.promptProfile`),
    accusationOutcomes: parseAccusationOutcomes(
      value.accusationOutcomes,
      `${source}.accusationOutcomes`,
    ),
    initialNotes: parseStringArray(value.initialNotes, `${source}.initialNotes`),
    openingMessage: parseNonEmptyString(value.openingMessage, `${source}.openingMessage`),
    ...(() => {
      const companionOpeningMessage = parseOptionalString(
        value.companionOpeningMessage,
        `${source}.companionOpeningMessage`,
      );

      return companionOpeningMessage ? { companionOpeningMessage } : {};
    })(),
    localReplyAddenda: parseOptionalStringRecord(value.localReplyAddenda, `${source}.localReplyAddenda`),
    offTopicRedirects: parseOptionalStringRecord(value.offTopicRedirects, `${source}.offTopicRedirects`),
    characterRelationships: parseCharacterRelationshipRecord(
      value.characterRelationships,
      `${source}.characterRelationships`,
    ),
    characterDialoguePolicies: parseCharacterDialoguePolicyRecord(
      value.characterDialoguePolicies,
      `${source}.characterDialoguePolicies`,
    ),
  };

  ensureKnownIds(caseDefinition, source);
  return caseDefinition;
}

export function loadCaseDefinitionsFromDirectory(casesDirectory: string): CaseDefinition[] {
  if (!existsSync(casesDirectory)) {
    throw new Error(`Cases directory not found at ${casesDirectory}.`);
  }

  const fileNames = readdirSync(casesDirectory)
    .filter((fileName) => fileName.endsWith(CASE_FILE_SUFFIX))
    .sort((left, right) => left.localeCompare(right));

  if (fileNames.length === 0) {
    throw new Error(`No case definition files found in ${casesDirectory}.`);
  }

  const seenCaseIds = new Set<string>();

  return fileNames.map((fileName) => {
    const filePath = resolve(casesDirectory, fileName);
    const parsed = parseCaseDefinition(
      JSON.parse(readFileSync(filePath, "utf8")) as unknown,
      `case file "${fileName}"`,
    );

    if (seenCaseIds.has(parsed.summary.id)) {
      throw new Error(`Duplicate case id "${parsed.summary.id}" loaded from ${fileName}.`);
    }

    seenCaseIds.add(parsed.summary.id);
    return parsed;
  });
}
