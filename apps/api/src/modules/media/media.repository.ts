import { Injectable } from "@nestjs/common";
import { PoolClient } from "pg";

import { DatabaseService } from "../database/database.service";

type EvidenceLookupRow = {
  evidence_item_id: string;
  metadata: unknown;
};

type InsertedJobRow = {
  created_at: Date;
  evidence_processing_job_id: string;
  operation: string;
  status: "pending" | "processing" | "completed" | "failed" | "cancelled";
};

export type QueuedMediaJob = {
  createdAt: string;
  id: string;
  operation: string;
  status: "pending" | "processing" | "completed" | "failed" | "cancelled";
};

type PersistEvidenceMediaInput = {
  caseId: string;
  evidenceId: string;
  media: unknown;
  requestedDerivatives: string[];
  storageKey: string;
};

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

@Injectable()
export class MediaRepository {
  constructor(private readonly databaseService: DatabaseService) {}

  isEnabled(): boolean {
    return this.databaseService.isEnabled();
  }

  async persistEvidenceMedia(input: PersistEvidenceMediaInput): Promise<QueuedMediaJob[] | null> {
    return this.databaseService.withTransaction(async (client) => {
      const evidence = await this.lockEvidence(client, input.caseId, input.evidenceId);

      if (!evidence) {
        return null;
      }

      const nextMetadata = {
        ...(isObjectRecord(evidence.metadata) ? evidence.metadata : {}),
        media: input.media,
      };

      await client.query(
        `
          UPDATE evidence_items
          SET
            storage_key = $2,
            metadata = $3::jsonb
          WHERE evidence_item_id = $1
        `,
        [evidence.evidence_item_id, input.storageKey, JSON.stringify(nextMetadata)],
      );

      await client.query(
        `
          DELETE FROM evidence_processing_jobs
          WHERE evidence_item_id = $1
            AND status IN ('pending', 'processing')
        `,
        [evidence.evidence_item_id],
      );

      const queuedJobs: QueuedMediaJob[] = [];

      for (const derivativeKind of input.requestedDerivatives) {
        const insertedJob = await client.query<InsertedJobRow>(
          `
            INSERT INTO evidence_processing_jobs (
              evidence_item_id,
              operation,
              status,
              payload
            )
            VALUES ($1, $2, 'pending', $3::jsonb)
            RETURNING
              evidence_processing_job_id,
              operation,
              status,
              created_at
          `,
          [
            evidence.evidence_item_id,
            `derive:${derivativeKind}`,
            JSON.stringify({
              caseId: input.caseId,
              derivativeKind,
              evidenceId: input.evidenceId,
              requestedAt: new Date().toISOString(),
            }),
          ],
        );

        const row = insertedJob.rows[0];

        if (!row) {
          throw new Error(`Failed to enqueue derivative job "${derivativeKind}".`);
        }

        queuedJobs.push({
          id: String(row.evidence_processing_job_id),
          operation: row.operation,
          status: row.status,
          createdAt: row.created_at.toISOString(),
        });
      }

      return queuedJobs;
    });
  }

  private async lockEvidence(
    client: PoolClient,
    caseId: string,
    evidenceId: string,
  ): Promise<EvidenceLookupRow | null> {
    const lookup = await client.query<EvidenceLookupRow>(
      `
        SELECT e.evidence_item_id, e.metadata
        FROM evidence_items e
        INNER JOIN cases c ON c.case_id = e.case_id
        WHERE c.slug = $1
          AND e.slug = $2
        FOR UPDATE
      `,
      [caseId, evidenceId],
    );

    return lookup.rows[0] ?? null;
  }
}
