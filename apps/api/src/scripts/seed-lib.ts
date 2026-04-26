import { readFileSync } from "node:fs";
import path from "node:path";

import { listCaseDefinitions } from "@detectives/case-engine";
import { Pool, PoolClient } from "pg";

import { resolveWorkspaceRoot } from "../config/workspace-env";

type SeedDatabaseOptions = {
  databaseUrl: string;
  resetForTests?: boolean;
};

function getSchemaSql(): string {
  const workspaceRoot = resolveWorkspaceRoot();
  const schemaPath = path.join(workspaceRoot, "database", "0001_init.sql");

  return readFileSync(schemaPath, "utf8");
}

async function resetDetectivesTables(client: PoolClient): Promise<void> {
  await client.query(`
    TRUNCATE TABLE
      accusation_attempts,
      conversation_messages,
      investigation_runtime_checkpoint_writes,
      investigation_runtime_checkpoints,
      investigation_sessions,
      evidence_processing_jobs,
      unlock_rules,
      evidence_items,
      characters,
      cases
    RESTART IDENTITY CASCADE
  `);
}

export async function seedDatabase(options: SeedDatabaseOptions): Promise<void> {
  const schemaSql = getSchemaSql();
  const pool = new Pool({
    connectionString: options.databaseUrl,
  });

  try {
    const client = await pool.connect();

    try {
      await client.query("BEGIN");
      await client.query(schemaSql);

      if (options.resetForTests) {
        await resetDetectivesTables(client);
      }

      const publishedCaseSlugs = listCaseDefinitions().map((caseDefinition) => caseDefinition.summary.id);

      if (publishedCaseSlugs.length > 0) {
        await client.query(
          `
            UPDATE cases
            SET status = 'archived',
                updated_at = now()
            WHERE slug <> ALL($1::text[])
          `,
          [publishedCaseSlugs],
        );
      }

      for (const caseDefinition of listCaseDefinitions()) {
        const caseResult = await client.query<{ case_id: string }>(
          `
            INSERT INTO cases (
              slug,
              title,
              premise,
              status,
              initial_character_slugs,
              initial_evidence_slugs,
              prompt_profile,
              accusation_responses,
              initial_notes,
              opening_message,
              companion_opening_message,
              solution
            )
            VALUES ($1, $2, $3, 'published', $4::text[], $5::text[], $6::jsonb, $7::jsonb, $8::jsonb, $9, $10, $11::jsonb)
            ON CONFLICT (slug)
            DO UPDATE SET
              title = EXCLUDED.title,
              premise = EXCLUDED.premise,
              status = EXCLUDED.status,
              initial_character_slugs = EXCLUDED.initial_character_slugs,
              initial_evidence_slugs = EXCLUDED.initial_evidence_slugs,
              prompt_profile = EXCLUDED.prompt_profile,
              accusation_responses = EXCLUDED.accusation_responses,
              initial_notes = EXCLUDED.initial_notes,
              opening_message = EXCLUDED.opening_message,
              companion_opening_message = EXCLUDED.companion_opening_message,
              solution = EXCLUDED.solution,
              updated_at = now()
            RETURNING case_id
          `,
          [
            caseDefinition.summary.id,
            caseDefinition.summary.title,
            caseDefinition.summary.premise,
            caseDefinition.initialCharacterIds,
            caseDefinition.initialEvidenceIds,
            JSON.stringify(caseDefinition.promptProfile),
            JSON.stringify(caseDefinition.accusationOutcomes),
            JSON.stringify(caseDefinition.initialNotes),
            caseDefinition.openingMessage,
            caseDefinition.companionOpeningMessage ?? null,
            JSON.stringify({
              culpritId: caseDefinition.culpritId,
              accompliceId: caseDefinition.accompliceId,
              suspectIds: caseDefinition.suspectIds,
            }),
          ],
        );

        const caseInternalId = caseResult.rows[0]?.case_id;

        if (!caseInternalId) {
          throw new Error(`Failed to upsert case ${caseDefinition.summary.id}.`);
        }

        const characterSlugs = caseDefinition.characters.map((character) => character.id);
        await client.query(
          `
            DELETE FROM characters
            WHERE case_id = $1
              AND NOT (slug = ANY($2::text[]))
          `,
          [caseInternalId, characterSlugs],
        );

        for (const character of caseDefinition.characters) {
          await client.query(
            `
              INSERT INTO characters (
                case_id,
                slug,
                name,
                role,
                demeanor,
                voice_profile,
                avatar_url,
                secret_profile
              )
              VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
              ON CONFLICT (case_id, slug)
              DO UPDATE SET
                name = EXCLUDED.name,
                role = EXCLUDED.role,
                demeanor = EXCLUDED.demeanor,
                voice_profile = EXCLUDED.voice_profile,
                avatar_url = EXCLUDED.avatar_url,
                secret_profile = EXCLUDED.secret_profile
            `,
            [
              caseInternalId,
              character.id,
              character.name,
              character.role,
              character.demeanor,
              character.voice,
              character.avatarUrl ?? "",
              JSON.stringify({
                defaultResponse: caseDefinition.defaultResponses[character.id] ?? "",
                localReplyAddendum: caseDefinition.localReplyAddenda[character.id] ?? "",
                offTopicRedirect: caseDefinition.offTopicRedirects[character.id] ?? "",
                relationships: caseDefinition.characterRelationships[character.id] ?? [],
                dialoguePolicy: caseDefinition.characterDialoguePolicies[character.id] ?? {
                  objectives: [],
                  allowedTopics: [],
                  forbiddenTopics: [],
                  deflectionTopics: [],
                },
              }),
            ],
          );
        }

        const evidenceSlugs = caseDefinition.evidence.map((evidence) => evidence.id);
        await client.query(
          `
            DELETE FROM evidence_items
            WHERE case_id = $1
              AND NOT (slug = ANY($2::text[]))
          `,
          [caseInternalId, evidenceSlugs],
        );

        for (const evidence of caseDefinition.evidence) {
          const media = evidence.media;
          const metadata = {
            ...(evidence.content ? { content: evidence.content } : {}),
            ...(media ? { media } : {}),
          };

          await client.query(
            `
              INSERT INTO evidence_items (
                case_id,
                slug,
                title,
                kind,
                description,
                location_label,
                storage_key,
                metadata
              )
              VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
              ON CONFLICT (case_id, slug)
              DO UPDATE SET
                title = EXCLUDED.title,
                kind = EXCLUDED.kind,
                description = EXCLUDED.description,
                location_label = EXCLUDED.location_label,
                storage_key = EXCLUDED.storage_key,
                metadata = EXCLUDED.metadata
            `,
            [
              caseInternalId,
              evidence.id,
              evidence.title,
              evidence.kind,
              evidence.description,
              evidence.location,
              media?.asset?.storageKey ?? null,
              JSON.stringify(metadata),
            ],
          );
        }

        const ruleSlugs = caseDefinition.rules.map((rule) => rule.id);
        await client.query(
          `
            DELETE FROM unlock_rules
            WHERE case_id = $1
              AND NOT (rule_slug = ANY($2::text[]))
          `,
          [caseInternalId, ruleSlugs],
        );

        for (const rule of caseDefinition.rules) {
          await client.query(
            `
              INSERT INTO unlock_rules (
                case_id,
                rule_slug,
                trigger_type,
                response_text,
                system_event_text,
                trigger_config,
                unlock_config
              )
              VALUES ($1, $2, 'message_keyword', $3, $4, $5::jsonb, $6::jsonb)
              ON CONFLICT (case_id, rule_slug)
              DO UPDATE SET
                trigger_type = EXCLUDED.trigger_type,
                response_text = EXCLUDED.response_text,
                system_event_text = EXCLUDED.system_event_text,
                trigger_config = EXCLUDED.trigger_config,
                unlock_config = EXCLUDED.unlock_config
            `,
            [
              caseInternalId,
              rule.id,
              rule.response,
              rule.systemEvent,
              JSON.stringify({
                ...(rule.trigger
                  ? { trigger: rule.trigger }
                  : {
                      characterId: rule.characterId,
                      keywords: rule.keywords,
                    }),
              }),
              JSON.stringify({
                unlockEvidenceIds: rule.unlockEvidenceIds,
                unlockCharacterIds: rule.unlockCharacterIds,
              }),
            ],
          );
        }
      }

      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

export async function resetAndSeedDatabaseForTests(databaseUrl: string): Promise<void> {
  await seedDatabase({
    databaseUrl,
    resetForTests: true,
  });
}
