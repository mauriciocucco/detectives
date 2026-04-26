import { Injectable } from "@nestjs/common";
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

import { DatabaseService } from "../database/database.service";

type CaseSummaryRow = {
  slug: string;
  title: string;
  premise: string;
};

type CaseDefinitionRow = CaseSummaryRow & {
  solution: unknown;
  initial_character_slugs: string[];
  initial_evidence_slugs: string[];
  prompt_profile: unknown;
  accusation_responses: unknown;
  initial_notes: unknown;
  opening_message: string;
  companion_opening_message: string | null;
};

type CharacterRow = {
  slug: string;
  name: string;
  role: string;
  demeanor: string;
  voice_profile: string;
  avatar_url: string;
  secret_profile: unknown;
};

type EvidenceRow = {
  slug: string;
  title: string;
  kind: EvidenceKind;
  description: string;
  location_label: string;
  storage_key: string | null;
  metadata: unknown;
};

type RuleRow = {
  rule_slug: string;
  response_text: string;
  system_event_text: string;
  trigger_config: unknown;
  unlock_config: unknown;
};

const VALID_ACCUSATION_VERDICTS = new Set<AccusationVerdict>(["correct", "partial", "wrong"]);
const VALID_INVESTIGATION_STATUSES = new Set<InvestigationStatus>(["active", "partial", "solved"]);
const VALID_RELATIONSHIP_DISCLOSURE_LEVELS = new Set<RelationshipDisclosureLevel>([
  "avoid",
  "hint",
  "direct",
]);
const VALID_EVIDENCE_CONTENT_FORMATS = new Set<EvidenceContentFormat>([
  "plain_text",
  "markdown",
  "transcript",
  "technical_report",
]);

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Invalid ${label}: expected a non-empty string.`);
  }

  return value;
}

function readStringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) {
    throw new Error(`Invalid ${label}: expected a string array.`);
  }

  return [...value];
}

function readOptionalString(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }

  return readString(value, label);
}

function readNonNegativeInteger(value: unknown, label: string): number {
  if (!Number.isInteger(value) || Number(value) < 0) {
    throw new Error(`Invalid ${label}: expected a non-negative integer.`);
  }

  return Number(value);
}

function readStringRecord(value: unknown, label: string): Record<string, string> {
  if (!isObjectRecord(value) || Object.values(value).some((entry) => typeof entry !== "string")) {
    throw new Error(`Invalid ${label}: expected an object with string values.`);
  }

  const record: Record<string, string> = {};

  for (const [key, entry] of Object.entries(value)) {
    record[key] = entry as string;
  }

  return record;
}

function readPromptProfile(value: unknown, label: string): CasePromptProfile {
  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${label}: expected an object.`);
  }

  return {
    caseInstructions: readStringArray(value.caseInstructions, `${label}.caseInstructions`),
    securityRules: readStringArray(value.securityRules, `${label}.securityRules`),
    characterInstructions: readStringRecord(
      value.characterInstructions,
      `${label}.characterInstructions`,
    ),
    refusalMessage: readString(value.refusalMessage, `${label}.refusalMessage`),
  };
}

function readCharacterRelationship(value: unknown, label: string): CharacterRelationship {
  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${label}: expected an object.`);
  }

  const disclosureLevel = readString(value.disclosureLevel, `${label}.disclosureLevel`);

  if (!VALID_RELATIONSHIP_DISCLOSURE_LEVELS.has(disclosureLevel as RelationshipDisclosureLevel)) {
    throw new Error(`Invalid ${label}.disclosureLevel: unsupported disclosure level "${disclosureLevel}".`);
  }

  return {
    targetCharacterId: readString(value.targetCharacterId, `${label}.targetCharacterId`),
    summary: readString(value.summary, `${label}.summary`),
    attitude: readString(value.attitude, `${label}.attitude`),
    disclosureLevel: disclosureLevel as RelationshipDisclosureLevel,
    investigationUse: readString(value.investigationUse, `${label}.investigationUse`),
  };
}

function readCharacterDialoguePolicy(value: unknown, label: string): CharacterDialoguePolicy {
  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${label}: expected an object.`);
  }

  return {
    objectives: readStringArray(value.objectives, `${label}.objectives`),
    allowedTopics: readStringArray(value.allowedTopics, `${label}.allowedTopics`),
    forbiddenTopics: readStringArray(value.forbiddenTopics, `${label}.forbiddenTopics`),
    deflectionTopics: readStringArray(value.deflectionTopics, `${label}.deflectionTopics`),
  };
}

function readAccusationVerdict(value: unknown, label: string): AccusationVerdict {
  const verdict = readString(value, label);

  if (!VALID_ACCUSATION_VERDICTS.has(verdict as AccusationVerdict)) {
    throw new Error(`Invalid ${label}: unsupported accusation verdict "${verdict}".`);
  }

  return verdict as AccusationVerdict;
}

function readInvestigationStatus(value: unknown, label: string): InvestigationStatus {
  const status = readString(value, label);

  if (!VALID_INVESTIGATION_STATUSES.has(status as InvestigationStatus)) {
    throw new Error(`Invalid ${label}: unsupported investigation status "${status}".`);
  }

  return status as InvestigationStatus;
}

function readAccusationOutcome(value: unknown, label: string): AccusationOutcome {
  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${label}: expected an object.`);
  }

  return {
    verdict: readAccusationVerdict(value.verdict, `${label}.verdict`),
    status: readInvestigationStatus(value.status, `${label}.status`),
    summary: readString(value.summary, `${label}.summary`),
    note: readString(value.note, `${label}.note`),
    unlockCharacterIds: readStringArray(value.unlockCharacterIds, `${label}.unlockCharacterIds`),
    unlockEvidenceIds: readStringArray(value.unlockEvidenceIds, `${label}.unlockEvidenceIds`),
  };
}

function readAccusationOutcomes(
  value: unknown,
  label: string,
  legacySolution?: { culpritId: string; accompliceId: string; suspectIds: string[] },
): AccusationOutcomes {
  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${label}: expected an object.`);
  }

  if (value.default === undefined || value.bySuspectId === undefined) {
    if (!legacySolution) {
      throw new Error(`Invalid ${label}: expected accusation outcomes or legacy responses.`);
    }

    return {
      default: {
        verdict: "wrong",
        status: "active",
        summary: readString(value.wrong, `${label}.wrong`),
        note: "La teoria actual no fue suficiente para cerrar el caso.",
        unlockCharacterIds: [],
        unlockEvidenceIds: [],
      },
      bySuspectId: {
        [legacySolution.culpritId]: {
          verdict: "correct",
          status: "solved",
          summary: readString(value.correct, `${label}.correct`),
          note: "El caso quedo resuelto con una acusacion correcta.",
          unlockCharacterIds: [],
          unlockEvidenceIds: [],
        },
        [legacySolution.accompliceId]: {
          verdict: "partial",
          status: "partial",
          summary: readString(value.partial, `${label}.partial`),
          note: "La acusacion fue parcialmente correcta y abrio una nueva rama.",
          unlockCharacterIds: [legacySolution.culpritId],
          unlockEvidenceIds: [],
        },
      },
    };
  }

  return {
    default: readAccusationOutcome(value.default, `${label}.default`),
    bySuspectId: isObjectRecord(value.bySuspectId)
      ? Object.fromEntries(
          Object.entries(value.bySuspectId).map(([suspectId, outcome]) => [
            suspectId,
            readAccusationOutcome(outcome, `${label}.bySuspectId.${suspectId}`),
          ]),
        )
      : (() => {
          throw new Error(`Invalid ${label}.bySuspectId: expected an object.`);
        })(),
  };
}

function readSolution(
  value: unknown,
  label: string,
): { culpritId: string; accompliceId: string; suspectIds: string[] } {
  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${label}: expected an object.`);
  }

  const culpritId = readString(value.culpritId, `${label}.culpritId`);
  const accompliceId = readString(value.accompliceId, `${label}.accompliceId`);
  const suspectIds =
    value.suspectIds === undefined
      ? Array.from(new Set([accompliceId, culpritId]))
      : readStringArray(value.suspectIds, `${label}.suspectIds`);

  return {
    culpritId,
    accompliceId,
    suspectIds,
  };
}

function readEvidenceAssetSource(
  value: unknown,
  label: string,
  fallback: EvidenceAssetSource,
): EvidenceAssetSource {
  if (value === undefined) {
    return fallback;
  }

  const source = readString(value, label);

  if (source !== "catalog" && source !== "ingested") {
    throw new Error(`Invalid ${label}: unsupported asset source "${source}".`);
  }

  return source;
}

function readEvidenceDerivativeStatus(
  value: unknown,
  label: string,
  fallback: EvidenceDerivativeStatus,
): EvidenceDerivativeStatus {
  if (value === undefined) {
    return fallback;
  }

  const status = readString(value, label);

  if (status !== "pending" && status !== "ready" && status !== "failed") {
    throw new Error(`Invalid ${label}: unsupported derivative status "${status}".`);
  }

  return status;
}

function readEvidenceMediaStatus(
  value: unknown,
  label: string,
  fallback: EvidenceMediaStatus,
): EvidenceMediaStatus {
  if (value === undefined) {
    return fallback;
  }

  const status = readString(value, label);

  if (status !== "missing" && status !== "pending" && status !== "ready" && status !== "failed") {
    throw new Error(`Invalid ${label}: unsupported media status "${status}".`);
  }

  return status;
}

function readEvidenceAsset(value: unknown, label: string): EvidenceAsset {
  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${label}: expected an object.`);
  }

  const storageProvider = readOptionalString(value.storageProvider, `${label}.storageProvider`);
  const checksumSha256 = readOptionalString(value.checksumSha256, `${label}.checksumSha256`);
  const uploadedAt = readOptionalString(value.uploadedAt, `${label}.uploadedAt`);
  const urlPath = readOptionalString(value.urlPath, `${label}.urlPath`);

  return {
    ...(storageProvider ? { storageProvider } : {}),
    storageKey: readString(value.storageKey, `${label}.storageKey`),
    fileName: readString(value.fileName, `${label}.fileName`),
    mediaType: readString(value.mediaType, `${label}.mediaType`),
    byteSize: readNonNegativeInteger(value.byteSize, `${label}.byteSize`),
    source: readEvidenceAssetSource(value.source, `${label}.source`, "catalog"),
    ...(checksumSha256 ? { checksumSha256 } : {}),
    ...(uploadedAt ? { uploadedAt } : {}),
    ...(urlPath ? { urlPath } : {}),
  };
}

function readEvidenceDerivative(value: unknown, label: string): EvidenceDerivative {
  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${label}: expected an object.`);
  }

  const asset = value.asset === undefined ? undefined : readEvidenceAsset(value.asset, `${label}.asset`);
  const errorMessage = readOptionalString(value.errorMessage, `${label}.errorMessage`);
  const updatedAt = readOptionalString(value.updatedAt, `${label}.updatedAt`);

  return {
    kind: readString(value.kind, `${label}.kind`),
    status: readEvidenceDerivativeStatus(value.status, `${label}.status`, asset ? "ready" : "pending"),
    ...(asset ? { asset } : {}),
    ...(errorMessage ? { errorMessage } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  };
}

function readEvidenceMedia(value: unknown, label: string): EvidenceMedia {
  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${label}: expected an object.`);
  }

  const asset = value.asset === undefined ? undefined : readEvidenceAsset(value.asset, `${label}.asset`);
  const derivatives = value.derivatives === undefined
    ? []
    : Array.isArray(value.derivatives)
      ? value.derivatives.map((entry, index) => readEvidenceDerivative(entry, `${label}.derivatives[${index}]`))
      : (() => {
          throw new Error(`Invalid ${label}.derivatives: expected an array.`);
        })();
  const updatedAt = readOptionalString(value.updatedAt, `${label}.updatedAt`);
  const fallbackStatus: EvidenceMediaStatus = asset
    ? derivatives.some((entry) => entry.status === "pending")
      ? "pending"
      : "ready"
    : derivatives.length > 0
      ? "pending"
      : "missing";

  return {
    status: readEvidenceMediaStatus(value.status, `${label}.status`, fallbackStatus),
    ...(asset ? { asset } : {}),
    derivatives,
    ...(updatedAt ? { updatedAt } : {}),
  };
}

function readEvidenceContent(value: unknown, label: string): EvidenceContent {
  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${label}: expected an object.`);
  }

  const format = readString(value.format, `${label}.format`);

  if (!VALID_EVIDENCE_CONTENT_FORMATS.has(format as EvidenceContentFormat)) {
    throw new Error(`Invalid ${label}.format: unsupported evidence content format "${format}".`);
  }

  return {
    format: format as EvidenceContentFormat,
    body: readString(value.body, `${label}.body`),
    ...(value.observations === undefined
      ? {}
      : { observations: readStringArray(value.observations, `${label}.observations`) }),
    ...(value.contradictions === undefined
      ? {}
      : { contradictions: readStringArray(value.contradictions, `${label}.contradictions`) }),
    ...(value.relatedCharacterIds === undefined
      ? {}
      : { relatedCharacterIds: readStringArray(value.relatedCharacterIds, `${label}.relatedCharacterIds`) }),
    ...(value.relatedEvidenceIds === undefined
      ? {}
      : { relatedEvidenceIds: readStringArray(value.relatedEvidenceIds, `${label}.relatedEvidenceIds`) }),
  };
}

function mapCharacter(row: CharacterRow): CharacterSummary {
  return {
    id: row.slug,
    name: row.name,
    role: row.role,
    demeanor: row.demeanor,
    voice: row.voice_profile,
    ...(row.avatar_url && { avatarUrl: row.avatar_url }),
  };
}

function mapEvidence(row: EvidenceRow): EvidenceSummary {
  const media = isObjectRecord(row.metadata) && row.metadata.media !== undefined
    ? readEvidenceMedia(row.metadata.media, `evidence.metadata.media for ${row.slug}`)
    : undefined;
  const content = isObjectRecord(row.metadata) && row.metadata.content !== undefined
    ? readEvidenceContent(row.metadata.content, `evidence.metadata.content for ${row.slug}`)
    : undefined;
  const normalizedMedia = media
    ? media
    : row.storage_key
      ? {
          status: "ready" as const,
          asset: {
            storageProvider: "local",
            storageKey: row.storage_key,
            fileName: row.slug,
            mediaType: "application/octet-stream",
            byteSize: 0,
            source: "catalog" as const,
          },
          derivatives: [],
        }
      : undefined;

  return {
    id: row.slug,
    title: row.title,
    kind: row.kind,
    description: row.description,
    location: row.location_label,
    ...(content ? { content } : {}),
    ...(normalizedMedia ? { media: normalizedMedia } : {}),
  };
}

function readUnlockTrigger(value: unknown, label: string): UnlockTrigger {
  if (!isObjectRecord(value)) {
    throw new Error(`Invalid ${label}: expected an object.`);
  }

  const type = readString(value.type, `${label}.type`);

  if (type === "keyword") {
    return {
      type,
      characterId: readString(value.characterId, `${label}.characterId`),
      anyKeywords:
        value.anyKeywords === undefined
          ? []
          : readStringArray(value.anyKeywords, `${label}.anyKeywords`),
      ...(value.allKeywords === undefined
        ? {}
        : { allKeywords: readStringArray(value.allKeywords, `${label}.allKeywords`) }),
      ...(value.requiredEvidenceIds === undefined
        ? {}
        : {
            requiredEvidenceIds: readStringArray(
              value.requiredEvidenceIds,
              `${label}.requiredEvidenceIds`,
            ),
          }),
      ...(value.requiredFlags === undefined
        ? {}
        : { requiredFlags: readStringArray(value.requiredFlags, `${label}.requiredFlags`) }),
    };
  }

  if (type === "evidence_reviewed") {
    return {
      type,
      evidenceId: readString(value.evidenceId, `${label}.evidenceId`),
      ...(value.requiredFlags === undefined
        ? {}
        : { requiredFlags: readStringArray(value.requiredFlags, `${label}.requiredFlags`) }),
    };
  }

  if (type === "accusation_partial") {
    return {
      type,
      suspectId: readString(value.suspectId, `${label}.suspectId`),
      ...(value.requiredEvidenceIds === undefined
        ? {}
        : {
            requiredEvidenceIds: readStringArray(
              value.requiredEvidenceIds,
              `${label}.requiredEvidenceIds`,
            ),
          }),
      ...(value.requiredFlags === undefined
        ? {}
        : { requiredFlags: readStringArray(value.requiredFlags, `${label}.requiredFlags`) }),
    };
  }

  throw new Error(`Invalid ${label}.type: unsupported unlock trigger type "${type}".`);
}

function mapRule(row: RuleRow): UnlockRule {
  if (!isObjectRecord(row.trigger_config)) {
    throw new Error(`Invalid trigger_config for rule "${row.rule_slug}".`);
  }

  if (!isObjectRecord(row.unlock_config)) {
    throw new Error(`Invalid unlock_config for rule "${row.rule_slug}".`);
  }

  const trigger = row.trigger_config.trigger === undefined
    ? undefined
    : readUnlockTrigger(row.trigger_config.trigger, `trigger_config.trigger for ${row.rule_slug}`);
  const characterId =
    trigger?.type === "keyword"
      ? trigger.characterId
      : readString(row.trigger_config.characterId, `trigger_config.characterId for ${row.rule_slug}`);
  const keywords =
    trigger?.type === "keyword"
      ? trigger.anyKeywords
      : readStringArray(row.trigger_config.keywords, `trigger_config.keywords for ${row.rule_slug}`);

  return {
    id: row.rule_slug,
    characterId,
    keywords,
    ...(trigger ? { trigger } : {}),
    unlockEvidenceIds: readStringArray(
      row.unlock_config.unlockEvidenceIds,
      `unlock_config.unlockEvidenceIds for ${row.rule_slug}`,
    ),
    unlockCharacterIds: readStringArray(
      row.unlock_config.unlockCharacterIds,
      `unlock_config.unlockCharacterIds for ${row.rule_slug}`,
    ),
    systemEvent: row.system_event_text,
    response: row.response_text,
  };
}

function readCharacterProfiles(rows: CharacterRow[]): {
  defaultResponses: Record<string, string>;
  localReplyAddenda: Record<string, string>;
  offTopicRedirects: Record<string, string>;
  characterRelationships: Record<string, CharacterRelationship[]>;
  characterDialoguePolicies: Record<string, CharacterDialoguePolicy>;
} {
  const defaultResponses: Record<string, string> = {};
  const localReplyAddenda: Record<string, string> = {};
  const offTopicRedirects: Record<string, string> = {};
  const characterRelationships: Record<string, CharacterRelationship[]> = {};
  const characterDialoguePolicies: Record<string, CharacterDialoguePolicy> = {};

  for (const row of rows) {
    if (!isObjectRecord(row.secret_profile)) {
      continue;
    }

    const defaultResponse = row.secret_profile.defaultResponse;
    const localReplyAddendum = row.secret_profile.localReplyAddendum;
    const offTopicRedirect = row.secret_profile.offTopicRedirect;

    if (typeof defaultResponse === "string") {
      defaultResponses[row.slug] = defaultResponse;
    }

    if (typeof localReplyAddendum === "string" && localReplyAddendum.trim()) {
      localReplyAddenda[row.slug] = localReplyAddendum;
    }

    if (typeof offTopicRedirect === "string" && offTopicRedirect.trim()) {
      offTopicRedirects[row.slug] = offTopicRedirect;
    }

    if (row.secret_profile.relationships !== undefined) {
      if (!Array.isArray(row.secret_profile.relationships)) {
        throw new Error(`Invalid secret_profile.relationships for ${row.slug}: expected an array.`);
      }

      characterRelationships[row.slug] = row.secret_profile.relationships.map((relationship, index) =>
        readCharacterRelationship(
          relationship,
          `secret_profile.relationships[${index}] for ${row.slug}`,
        ),
      );
    }

    if (row.secret_profile.dialoguePolicy !== undefined) {
      characterDialoguePolicies[row.slug] = readCharacterDialoguePolicy(
        row.secret_profile.dialoguePolicy,
        `secret_profile.dialoguePolicy for ${row.slug}`,
      );
    }
  }

  return {
    defaultResponses,
    localReplyAddenda,
    offTopicRedirects,
    characterRelationships,
    characterDialoguePolicies,
  };
}

@Injectable()
export class CasesRepository {
  constructor(private readonly databaseService: DatabaseService) {}

  isEnabled(): boolean {
    return this.databaseService.isEnabled();
  }

  async listCaseSummaries(): Promise<CaseSummary[]> {
    const result = await this.databaseService.query<CaseSummaryRow>(
      `
        SELECT slug, title, premise
        FROM cases
        WHERE status = 'published'
        ORDER BY case_id ASC
      `,
    );

    return result.rows.map((row) => ({
      id: row.slug,
      title: row.title,
      premise: row.premise,
    }));
  }

  async getCaseSummary(caseId: string): Promise<CaseSummary | null> {
    const result = await this.databaseService.query<CaseSummaryRow>(
      `
        SELECT slug, title, premise
        FROM cases
        WHERE slug = $1
          AND status = 'published'
      `,
      [caseId],
    );

    const row = result.rows[0];

    if (!row) {
      return null;
    }

    return {
      id: row.slug,
      title: row.title,
      premise: row.premise,
    };
  }

  async getCaseDefinition(caseId: string): Promise<CaseDefinition | null> {
    const caseResult = await this.databaseService.query<CaseDefinitionRow>(
      `
        SELECT
          slug,
          title,
          premise,
          solution,
          initial_character_slugs,
          initial_evidence_slugs,
          prompt_profile,
          accusation_responses,
          initial_notes,
          opening_message,
          companion_opening_message
        FROM cases
        WHERE slug = $1
          AND status = 'published'
      `,
      [caseId],
    );

    const caseRow = caseResult.rows[0];

    if (!caseRow) {
      return null;
    }

    const [characterResult, evidenceResult, ruleResult] = await Promise.all([
      this.databaseService.query<CharacterRow>(
        `
          SELECT slug, name, role, demeanor, voice_profile, avatar_url, secret_profile
          FROM characters
          WHERE case_id = (SELECT case_id FROM cases WHERE slug = $1)
          ORDER BY character_id ASC
        `,
        [caseId],
      ),
      this.databaseService.query<EvidenceRow>(
        `
          SELECT slug, title, kind, description, location_label, storage_key, metadata
          FROM evidence_items
          WHERE case_id = (SELECT case_id FROM cases WHERE slug = $1)
          ORDER BY evidence_item_id ASC
        `,
        [caseId],
      ),
      this.databaseService.query<RuleRow>(
        `
          SELECT rule_slug, response_text, system_event_text, trigger_config, unlock_config
          FROM unlock_rules
          WHERE case_id = (SELECT case_id FROM cases WHERE slug = $1)
          ORDER BY unlock_rule_id ASC
        `,
        [caseId],
      ),
    ]);

    const solution = readSolution(caseRow.solution, `cases.solution for ${caseId}`);
    const characterProfiles = readCharacterProfiles(characterResult.rows);

    return {
      summary: {
        id: caseRow.slug,
        title: caseRow.title,
        premise: caseRow.premise,
      },
      characters: characterResult.rows.map(mapCharacter),
      evidence: evidenceResult.rows.map(mapEvidence),
      initialCharacterIds: caseRow.initial_character_slugs ?? [],
      initialEvidenceIds: caseRow.initial_evidence_slugs ?? [],
      culpritId: solution.culpritId,
      accompliceId: solution.accompliceId,
      suspectIds: solution.suspectIds,
      rules: ruleResult.rows.map(mapRule),
      defaultResponses: characterProfiles.defaultResponses,
      promptProfile: readPromptProfile(caseRow.prompt_profile, `cases.prompt_profile for ${caseId}`),
      accusationOutcomes: readAccusationOutcomes(
        caseRow.accusation_responses,
        `cases.accusation_responses for ${caseId}`,
        solution,
      ),
      initialNotes: readStringArray(caseRow.initial_notes, `cases.initial_notes for ${caseId}`),
      openingMessage: readString(caseRow.opening_message, `cases.opening_message for ${caseId}`),
      ...(caseRow.companion_opening_message
        ? {
            companionOpeningMessage: readString(
              caseRow.companion_opening_message,
              `cases.companion_opening_message for ${caseId}`,
            ),
          }
        : {}),
      localReplyAddenda: characterProfiles.localReplyAddenda,
      offTopicRedirects: characterProfiles.offTopicRedirects,
      characterRelationships: characterProfiles.characterRelationships,
      characterDialoguePolicies: characterProfiles.characterDialoguePolicies,
    };
  }
}
