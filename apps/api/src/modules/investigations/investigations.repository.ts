import { Injectable, NotFoundException } from "@nestjs/common";
import { PoolClient, QueryResult, QueryResultRow } from "pg";
import {
  InvestigationAccusationReviewOption,
  InvestigationRuntimePendingInterrupt,
  InvestigationSession,
  InvestigationRuntimePhase,
  InvestigationRuntimeState,
  InvestigationSuggestedAction,
  InvestigationSessionSummary,
  Message,
  MessageMetadata,
} from "@detectives/contracts";

import { DatabaseService } from "../database/database.service";

type SessionRow = {
  investigation_session_id: string;
  case_slug: string;
  case_title: string;
  status: InvestigationSession["status"];
  unlocked_character_slugs: string[];
  unlocked_evidence_slugs: string[];
  flags: unknown;
  notes: unknown;
  runtime_state: unknown;
  last_outcome: string | null;
};

type SessionSummaryRow = {
  investigation_session_id: string;
  case_slug: string;
  case_title: string;
  status: InvestigationSession["status"];
  unlocked_character_count: number;
  unlocked_evidence_count: number;
  message_count: number;
  created_at: Date;
  updated_at: Date;
  last_outcome: string | null;
};

type MessageRow = {
  conversation_message_id: string;
  author: Message["author"];
  content: string;
  created_at: Date;
  character_slug: string | null;
  metadata: unknown;
};

type CaseLookupRow = {
  case_id: string;
};

type CharacterLookupRow = {
  character_id: string;
  slug: string;
};

type Queryable = {
  query<Row extends QueryResultRow>(
    statement: string,
    values?: unknown[],
  ): Promise<QueryResult<Row>>;
};

const VALID_RUNTIME_PHASES = new Set<InvestigationRuntimePhase>([
  "briefing",
  "fieldwork",
  "interrogation",
  "analysis",
  "accusation",
  "resolution",
]);

function ensureStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter((item): item is string => typeof item === "string");
}

function ensureMessageMetadata(value: unknown): MessageMetadata | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }

  return Object.keys(value).length > 0 ? (value as MessageMetadata) : undefined;
}

function ensureNumberRecord(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }

  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, number] =>
        typeof entry[1] === "number" && Number.isFinite(entry[1]),
    ),
  );
}

function ensureSuggestedActions(
  value: unknown,
): InvestigationSuggestedAction[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.flatMap((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return [];
    }

    const candidate = entry as Partial<InvestigationSuggestedAction>;

    if (
      typeof candidate.id !== "string" ||
      typeof candidate.kind !== "string" ||
      typeof candidate.label !== "string" ||
      typeof candidate.rationale !== "string"
    ) {
      return [];
    }

    return [
      {
        id: candidate.id || `choice-${index}`,
        kind: candidate.kind as InvestigationSuggestedAction["kind"],
        label: candidate.label,
        rationale: candidate.rationale,
        ...(typeof candidate.targetId === "string"
          ? { targetId: candidate.targetId }
          : {}),
      },
    ];
  });
}

function ensureAccusationReviewOptions(
  value: unknown,
): InvestigationAccusationReviewOption[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return [];
    }

    const candidate = entry as Partial<InvestigationAccusationReviewOption>;

    if (
      typeof candidate.suspectId !== "string" ||
      typeof candidate.label !== "string" ||
      typeof candidate.rationale !== "string"
    ) {
      return [];
    }

    return [
      {
        suspectId: candidate.suspectId,
        label: candidate.label,
        rationale: candidate.rationale,
      },
    ];
  });
}

function ensurePendingInterrupt(
  value: unknown,
): InvestigationRuntimePendingInterrupt | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }

  const candidate = value as Partial<InvestigationRuntimePendingInterrupt>;

  if (candidate.kind === "player_choice") {
    return {
      kind: "player_choice",
      choices: ensureSuggestedActions(candidate.choices),
    };
  }

  if (candidate.kind === "accusation_review") {
    return {
      kind: "accusation_review",
      suspects: ensureAccusationReviewOptions(candidate.suspects),
    };
  }

  return undefined;
}

function ensureRuntimeState(
  value: unknown,
  sessionId: string,
): InvestigationRuntimeState | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }

  const candidate = value as Partial<InvestigationRuntimeState>;
  const phase = VALID_RUNTIME_PHASES.has(
    candidate.phase as InvestigationRuntimePhase,
  )
    ? (candidate.phase as InvestigationRuntimePhase)
    : "briefing";
  const pendingInterrupt = ensurePendingInterrupt(candidate.pendingInterrupt);

  return {
    threadId:
      typeof candidate.threadId === "string" && candidate.threadId
        ? candidate.threadId
        : sessionId,
    phase,
    turn:
      typeof candidate.turn === "number" &&
      Number.isInteger(candidate.turn) &&
      candidate.turn >= 0
        ? candidate.turn
        : 0,
    currentSceneId:
      typeof candidate.currentSceneId === "string" && candidate.currentSceneId
        ? candidate.currentSceneId
        : "scene-briefing",
    journal: ensureStringArray(candidate.journal),
    pendingChoices: ensureSuggestedActions(candidate.pendingChoices),
    ...(pendingInterrupt ? { pendingInterrupt } : {}),
    trustByCharacter: ensureNumberRecord(candidate.trustByCharacter),
    suspicionByCharacter: ensureNumberRecord(candidate.suspicionByCharacter),
    ...(typeof candidate.activeCharacterId === "string"
      ? { activeCharacterId: candidate.activeCharacterId }
      : {}),
    ...(typeof candidate.lastSceneSummary === "string"
      ? { lastSceneSummary: candidate.lastSceneSummary }
      : {}),
  };
}

function mapMessageRow(row: MessageRow): Message {
  const metadata = ensureMessageMetadata(row.metadata);

  return {
    id: String(row.conversation_message_id),
    author: row.author,
    content: row.content,
    createdAt: row.created_at.toISOString(),
    ...(row.character_slug ? { characterId: row.character_slug } : {}),
    ...(metadata ? { metadata } : {}),
  };
}

function mapSessionSummaryRow(
  row: SessionSummaryRow,
): InvestigationSessionSummary {
  return {
    id: String(row.investigation_session_id),
    caseId: row.case_slug,
    caseTitle: row.case_title,
    status: row.status,
    unlockedCharacterCount: row.unlocked_character_count,
    unlockedEvidenceCount: row.unlocked_evidence_count,
    messageCount: row.message_count,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    ...(row.last_outcome ? { lastOutcome: row.last_outcome } : {}),
  };
}

@Injectable()
export class InvestigationsRepository {
  constructor(private readonly databaseService: DatabaseService) {}

  isEnabled(): boolean {
    return this.databaseService.isEnabled();
  }

  private isValidSessionId(sessionId: string): boolean {
    return /^\d+$/.test(sessionId);
  }

  async setSessionToken(sessionId: string, token: string): Promise<void> {
    if (!this.isValidSessionId(sessionId)) return;
    await this.databaseService.query(
      `UPDATE investigation_sessions SET session_token = $2 WHERE investigation_session_id = $1`,
      [sessionId, token],
    );
  }

  async getSessionToken(sessionId: string): Promise<string | null> {
    if (!this.isValidSessionId(sessionId)) return null;
    const result = await this.databaseService.query<{
      session_token: string | null;
    }>(
      `SELECT session_token FROM investigation_sessions WHERE investigation_session_id = $1`,
      [sessionId],
    );

    return result.rows[0]?.session_token ?? null;
  }

  async createSession(
    session: InvestigationSession,
  ): Promise<InvestigationSession> {
    return this.databaseService.withTransaction(async (client) => {
      const caseInternalId = await this.resolveCaseInternalId(
        client,
        session.caseId,
      );
      const insertedSession = await client.query<SessionRow>(
        `
          INSERT INTO investigation_sessions (
            case_id,
            status,
            unlocked_character_slugs,
            unlocked_evidence_slugs,
            flags,
            notes,
            runtime_state,
            last_outcome
          )
          VALUES ($1, $2, $3::text[], $4::text[], $5::jsonb, $6::jsonb, $7::jsonb, $8)
          RETURNING
            investigation_session_id,
            (SELECT slug FROM cases WHERE case_id = investigation_sessions.case_id) AS case_slug,
            (SELECT title FROM cases WHERE case_id = investigation_sessions.case_id) AS case_title,
            status,
            unlocked_character_slugs,
            unlocked_evidence_slugs,
            flags,
            notes,
            runtime_state,
            last_outcome
        `,
        [
          caseInternalId,
          session.status,
          session.unlockedCharacterIds,
          session.unlockedEvidenceIds,
          JSON.stringify(session.flags),
          JSON.stringify(session.notes),
          JSON.stringify(session.runtime ?? {}),
          session.lastOutcome ?? null,
        ],
      );

      const sessionId = insertedSession.rows[0]?.investigation_session_id;

      if (!sessionId) {
        throw new Error("Failed to create investigation session.");
      }

      await this.insertMessages(
        client,
        sessionId,
        caseInternalId,
        session.messages,
      );

      return this.getSessionOrThrow(sessionId, client);
    });
  }

  async getSessionById(
    sessionId: string,
  ): Promise<InvestigationSession | null> {
    if (!this.isEnabled()) {
      return null;
    }

    return this.getSession(sessionId);
  }

  async listSessions(caseId?: string): Promise<InvestigationSessionSummary[]> {
    if (!this.isEnabled()) {
      return [];
    }

    const result = await this.databaseService.query<SessionSummaryRow>(
      `
        SELECT
          s.investigation_session_id,
          c.slug AS case_slug,
          c.title AS case_title,
          s.status,
          COALESCE(array_length(s.unlocked_character_slugs, 1), 0) AS unlocked_character_count,
          COALESCE(array_length(s.unlocked_evidence_slugs, 1), 0) AS unlocked_evidence_count,
          COALESCE(message_stats.message_count, 0) AS message_count,
          s.created_at,
          s.updated_at,
          s.last_outcome
        FROM investigation_sessions s
        INNER JOIN cases c ON c.case_id = s.case_id
        LEFT JOIN (
          SELECT
            investigation_session_id,
            COUNT(*)::int AS message_count
          FROM conversation_messages
          GROUP BY investigation_session_id
        ) AS message_stats ON message_stats.investigation_session_id = s.investigation_session_id
        WHERE ($1::text IS NULL OR c.slug = $1)
        ORDER BY s.updated_at DESC, s.investigation_session_id DESC
      `,
      [caseId ?? null],
    );

    return result.rows.map(mapSessionSummaryRow);
  }

  async saveSession(
    session: InvestigationSession,
    newMessages: Message[],
    accusation?: {
      suspectId: string;
      rationale: string;
      verdict: "correct" | "partial" | "wrong";
      summary: string;
    },
  ): Promise<InvestigationSession> {
    return this.databaseService.withTransaction(async (client) => {
      const caseInternalId = await this.resolveCaseInternalId(
        client,
        session.caseId,
      );
      await client.query(
        `
          UPDATE investigation_sessions
          SET
            status = $2,
            unlocked_character_slugs = $3::text[],
            unlocked_evidence_slugs = $4::text[],
            flags = $5::jsonb,
            notes = $6::jsonb,
            runtime_state = $7::jsonb,
            last_outcome = $8,
            updated_at = now()
          WHERE investigation_session_id = $1
        `,
        [
          session.id,
          session.status,
          session.unlockedCharacterIds,
          session.unlockedEvidenceIds,
          JSON.stringify(session.flags),
          JSON.stringify(session.notes),
          JSON.stringify(session.runtime ?? {}),
          session.lastOutcome ?? null,
        ],
      );

      await this.insertMessages(
        client,
        session.id,
        caseInternalId,
        newMessages,
      );

      if (accusation) {
        await client.query(
          `
            INSERT INTO accusation_attempts (
              investigation_session_id,
              suspect_slug,
              verdict,
              rationale,
              summary
            )
            VALUES ($1, $2, $3, $4, $5)
          `,
          [
            session.id,
            accusation.suspectId,
            accusation.verdict,
            accusation.rationale,
            accusation.summary,
          ],
        );
      }

      return this.getSessionOrThrow(session.id, client);
    });
  }

  private async getSession(
    sessionId: string,
    client?: PoolClient,
  ): Promise<InvestigationSession | null> {
    if (!this.isValidSessionId(sessionId)) return null;
    const queryable: Queryable = client ?? {
      query: this.databaseService.query.bind(this.databaseService),
    };
    const sessionResult = await queryable.query<SessionRow>(
      `
        SELECT
          s.investigation_session_id,
          c.slug AS case_slug,
          c.title AS case_title,
          s.status,
          s.unlocked_character_slugs,
          s.unlocked_evidence_slugs,
          s.flags,
          s.notes,
          s.runtime_state,
          s.last_outcome
        FROM investigation_sessions s
        INNER JOIN cases c ON c.case_id = s.case_id
        WHERE s.investigation_session_id = $1
      `,
      [sessionId],
    );

    const row = sessionResult.rows[0];

    if (!row) {
      return null;
    }

    const messageResult = await queryable.query<MessageRow>(
      `
        SELECT
          m.conversation_message_id,
          m.author,
          m.content,
          m.created_at,
          ch.slug AS character_slug,
          m.metadata
        FROM conversation_messages m
        LEFT JOIN characters ch ON ch.character_id = m.character_id
        WHERE m.investigation_session_id = $1
        ORDER BY m.conversation_message_id ASC
      `,
      [sessionId],
    );
    const runtimeState = ensureRuntimeState(
      row.runtime_state,
      String(row.investigation_session_id),
    );

    return {
      id: String(row.investigation_session_id),
      caseId: row.case_slug,
      caseTitle: row.case_title,
      status: row.status,
      unlockedCharacterIds: row.unlocked_character_slugs ?? [],
      unlockedEvidenceIds: row.unlocked_evidence_slugs ?? [],
      flags: ensureStringArray(row.flags),
      notes: ensureStringArray(row.notes),
      messages: messageResult.rows.map(mapMessageRow),
      ...(runtimeState ? { runtime: runtimeState } : {}),
      ...(row.last_outcome ? { lastOutcome: row.last_outcome } : {}),
    };
  }

  private async getSessionOrThrow(
    sessionId: string,
    client?: PoolClient,
  ): Promise<InvestigationSession> {
    const session = await this.getSession(sessionId, client);

    if (!session) {
      throw new NotFoundException(`Session ${sessionId} was not found.`);
    }

    return session;
  }

  private async resolveCaseInternalId(
    client: PoolClient,
    caseSlug: string,
  ): Promise<string> {
    const result = await client.query<CaseLookupRow>(
      `
        SELECT case_id
        FROM cases
        WHERE slug = $1
      `,
      [caseSlug],
    );

    const caseId = result.rows[0]?.case_id;

    if (!caseId) {
      throw new NotFoundException(
        `Case ${caseSlug} is not present in PostgreSQL. Run pnpm db:seed first.`,
      );
    }

    return String(caseId);
  }

  private async resolveCharacterLookup(
    client: PoolClient,
    caseInternalId: string,
  ): Promise<Map<string, string>> {
    const result = await client.query<CharacterLookupRow>(
      `
        SELECT character_id, slug
        FROM characters
        WHERE case_id = $1
      `,
      [caseInternalId],
    );

    return new Map(
      result.rows.map((row: CharacterLookupRow) => [
        row.slug,
        String(row.character_id),
      ]),
    );
  }

  private async insertMessages(
    client: PoolClient,
    sessionId: string,
    caseInternalId: string,
    messages: Message[],
  ): Promise<void> {
    if (messages.length === 0) {
      return;
    }

    const characterLookup = await this.resolveCharacterLookup(
      client,
      caseInternalId,
    );

    for (const message of messages) {
      const characterInternalId = message.characterId
        ? (characterLookup.get(message.characterId) ?? null)
        : null;

      await client.query(
        `
          INSERT INTO conversation_messages (
            investigation_session_id,
            author,
            character_id,
            content,
            metadata
          )
          VALUES ($1, $2, $3, $4, $5::jsonb)
        `,
        [
          sessionId,
          message.author,
          characterInternalId,
          message.content,
          JSON.stringify(message.metadata ?? {}),
        ],
      );
    }
  }
}
