import {
  BaseCheckpointSaver,
  Checkpoint,
  CheckpointMetadata,
  CheckpointTuple,
  copyCheckpoint,
  MemorySaver,
} from "@langchain/langgraph";

import { DatabaseService } from "../database/database.service";

type SaverConfig = Parameters<BaseCheckpointSaver["get"]>[0];
type SaverListOptions = Parameters<BaseCheckpointSaver["list"]>[1];

export type InvestigationRuntimeSaver = BaseCheckpointSaver & {
  deleteThread(threadId: string): Promise<void>;
  deleteNamespace(threadId: string, checkpointNamespace: string): Promise<void>;
};

type CheckpointRow = {
  thread_id: string;
  checkpoint_ns: string;
  checkpoint_id: string;
  parent_checkpoint_id: string | null;
  checkpoint: Buffer;
  metadata: Buffer;
};

type PendingWriteRow = {
  task_id: string;
  write_idx: number;
  channel: string;
  value: Buffer;
};

const TASKS_CHANNEL = "__pregel_tasks";
const WRITES_IDX_MAP: Record<string, number> = {
  __error__: -1,
  __scheduled__: -2,
  __interrupt__: -3,
  __resume__: -4,
};

function getThreadId(config: SaverConfig): string | undefined {
  const candidate = config.configurable?.thread_id;

  return typeof candidate === "string" && candidate ? candidate : undefined;
}

function getCheckpointNamespace(config: SaverConfig): string {
  const candidate = config.configurable?.checkpoint_ns;

  return typeof candidate === "string" ? candidate : "";
}

function getCheckpointId(config: SaverConfig): string | undefined {
  const direct = config.configurable?.checkpoint_id;

  if (typeof direct === "string" && direct) {
    return direct;
  }

  const legacy = config.configurable?.thread_ts;

  return typeof legacy === "string" && legacy ? legacy : undefined;
}

function compareChannelVersions(a: string | number, b: string | number): number {
  if (typeof a === "number" && typeof b === "number") {
    return Math.sign(a - b);
  }

  return String(a).localeCompare(String(b));
}

function maxChannelVersion(...versions: Array<string | number>): string | number {
  return versions.reduce((max, version, index) => {
    if (index === 0) {
      return version;
    }

    return compareChannelVersions(max, version) >= 0 ? max : version;
  });
}

export class InvestigationRuntimePostgresSaver extends BaseCheckpointSaver {
  constructor(private readonly databaseService: DatabaseService) {
    super();
  }

  async getTuple(config: SaverConfig): Promise<CheckpointTuple | undefined> {
    const threadId = getThreadId(config);

    if (!threadId) {
      return undefined;
    }

    const checkpointNamespace = getCheckpointNamespace(config);
    const requestedCheckpointId = getCheckpointId(config);
    const row = requestedCheckpointId
      ? await this.getExactCheckpoint(threadId, checkpointNamespace, requestedCheckpointId)
      : await this.getLatestCheckpoint(threadId, checkpointNamespace);

    if (!row) {
      return undefined;
    }

    return this.mapCheckpointRowToTuple(row, requestedCheckpointId ? config : {
      configurable: {
        thread_id: threadId,
        checkpoint_ns: checkpointNamespace,
        checkpoint_id: row.checkpoint_id,
      },
    });
  }

  async *list(
    config: SaverConfig,
    options?: SaverListOptions,
  ): AsyncGenerator<CheckpointTuple> {
    const threadId = getThreadId(config);
    const checkpointNamespace = config.configurable?.checkpoint_ns;
    const checkpointId = getCheckpointId(config);
    const beforeCheckpointId = getCheckpointId(options?.before ?? {});
    const rows = await this.databaseService.query<CheckpointRow>(
      `
        SELECT
          thread_id,
          checkpoint_ns,
          checkpoint_id,
          parent_checkpoint_id,
          checkpoint,
          metadata
        FROM investigation_runtime_checkpoints
        WHERE ($1::text IS NULL OR thread_id = $1)
          AND ($2::text IS NULL OR checkpoint_ns = $2)
          AND ($3::text IS NULL OR checkpoint_id = $3)
          AND ($4::text IS NULL OR checkpoint_id < $4)
        ORDER BY thread_id ASC, checkpoint_ns ASC, checkpoint_id DESC
      `,
      [
        threadId ?? null,
        typeof checkpointNamespace === "string" ? checkpointNamespace : null,
        checkpointId ?? null,
        beforeCheckpointId ?? null,
      ],
    );
    let remaining = options?.limit;

    for (const row of rows.rows) {
      const tuple = await this.mapCheckpointRowToTuple(row, {
        configurable: {
          thread_id: row.thread_id,
          checkpoint_ns: row.checkpoint_ns,
          checkpoint_id: row.checkpoint_id,
        },
      });
      const metadata = tuple.metadata ?? {};

      if (
        options?.filter &&
        !Object.entries(options.filter).every(([key, value]) => {
          return (metadata as Record<string, unknown>)[key] === value;
        })
      ) {
        continue;
      }

      if (remaining !== undefined) {
        if (remaining <= 0) {
          break;
        }

        remaining -= 1;
      }

      yield tuple;
    }
  }

  async put(
    config: SaverConfig,
    checkpoint: Checkpoint,
    metadata: CheckpointMetadata,
  ): Promise<SaverConfig> {
    const threadId = getThreadId(config);

    if (!threadId) {
      throw new Error(
        "Failed to put checkpoint. RunnableConfig is missing configurable.thread_id.",
      );
    }

    const checkpointNamespace = getCheckpointNamespace(config);
    const parentCheckpointId = getCheckpointId(config);
    const preparedCheckpoint = copyCheckpoint(checkpoint);
    const [, serializedCheckpoint] = await this.serde.dumpsTyped(preparedCheckpoint);
    const [, serializedMetadata] = await this.serde.dumpsTyped(metadata);

    await this.databaseService.query(
      `
        INSERT INTO investigation_runtime_checkpoints (
          thread_id,
          checkpoint_ns,
          checkpoint_id,
          parent_checkpoint_id,
          checkpoint,
          metadata
        )
        VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (thread_id, checkpoint_ns, checkpoint_id)
        DO UPDATE SET
          parent_checkpoint_id = EXCLUDED.parent_checkpoint_id,
          checkpoint = EXCLUDED.checkpoint,
          metadata = EXCLUDED.metadata
      `,
      [
        threadId,
        checkpointNamespace,
        checkpoint.id,
        parentCheckpointId ?? null,
        Buffer.from(serializedCheckpoint),
        Buffer.from(serializedMetadata),
      ],
    );

    return {
      configurable: {
        thread_id: threadId,
        checkpoint_ns: checkpointNamespace,
        checkpoint_id: checkpoint.id,
      },
    };
  }

  async putWrites(
    config: SaverConfig,
    writes: Array<[string, unknown]>,
    taskId: string,
  ): Promise<void> {
    const threadId = getThreadId(config);

    if (!threadId) {
      throw new Error(
        "Failed to put writes. RunnableConfig is missing configurable.thread_id.",
      );
    }

    const checkpointId = getCheckpointId(config);

    if (!checkpointId) {
      throw new Error(
        "Failed to put writes. RunnableConfig is missing configurable.checkpoint_id.",
      );
    }

    const checkpointNamespace = getCheckpointNamespace(config);

    for (const [index, [channel, value]] of writes.entries()) {
      const [, serializedValue] = await this.serde.dumpsTyped(value);
      const writeIndex = WRITES_IDX_MAP[channel] ?? index;

      if (writeIndex >= 0) {
        await this.databaseService.query(
          `
            INSERT INTO investigation_runtime_checkpoint_writes (
              thread_id,
              checkpoint_ns,
              checkpoint_id,
              task_id,
              write_idx,
              channel,
              value
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7)
            ON CONFLICT (thread_id, checkpoint_ns, checkpoint_id, task_id, write_idx)
            DO NOTHING
          `,
          [
            threadId,
            checkpointNamespace,
            checkpointId,
            taskId,
            writeIndex,
            channel,
            Buffer.from(serializedValue),
          ],
        );

        continue;
      }

      await this.databaseService.query(
        `
          INSERT INTO investigation_runtime_checkpoint_writes (
            thread_id,
            checkpoint_ns,
            checkpoint_id,
            task_id,
            write_idx,
            channel,
            value
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7)
          ON CONFLICT (thread_id, checkpoint_ns, checkpoint_id, task_id, write_idx)
          DO UPDATE SET
            channel = EXCLUDED.channel,
            value = EXCLUDED.value
        `,
        [
          threadId,
          checkpointNamespace,
          checkpointId,
          taskId,
          writeIndex,
          channel,
          Buffer.from(serializedValue),
        ],
      );
    }
  }

  async deleteThread(threadId: string): Promise<void> {
    await this.databaseService.query(
      `
        DELETE FROM investigation_runtime_checkpoint_writes
        WHERE thread_id = $1
      `,
      [threadId],
    );
    await this.databaseService.query(
      `
        DELETE FROM investigation_runtime_checkpoints
        WHERE thread_id = $1
      `,
      [threadId],
    );
  }

  async deleteNamespace(
    threadId: string,
    checkpointNamespace: string,
  ): Promise<void> {
    await this.databaseService.query(
      `
        DELETE FROM investigation_runtime_checkpoint_writes
        WHERE thread_id = $1
          AND checkpoint_ns = $2
      `,
      [threadId, checkpointNamespace],
    );
    await this.databaseService.query(
      `
        DELETE FROM investigation_runtime_checkpoints
        WHERE thread_id = $1
          AND checkpoint_ns = $2
      `,
      [threadId, checkpointNamespace],
    );
  }

  private async getExactCheckpoint(
    threadId: string,
    checkpointNamespace: string,
    checkpointId: string,
  ): Promise<CheckpointRow | undefined> {
    const result = await this.databaseService.query<CheckpointRow>(
      `
        SELECT
          thread_id,
          checkpoint_ns,
          checkpoint_id,
          parent_checkpoint_id,
          checkpoint,
          metadata
        FROM investigation_runtime_checkpoints
        WHERE thread_id = $1
          AND checkpoint_ns = $2
          AND checkpoint_id = $3
        LIMIT 1
      `,
      [threadId, checkpointNamespace, checkpointId],
    );

    return result.rows[0];
  }

  private async getLatestCheckpoint(
    threadId: string,
    checkpointNamespace: string,
  ): Promise<CheckpointRow | undefined> {
    const result = await this.databaseService.query<CheckpointRow>(
      `
        SELECT
          thread_id,
          checkpoint_ns,
          checkpoint_id,
          parent_checkpoint_id,
          checkpoint,
          metadata
        FROM investigation_runtime_checkpoints
        WHERE thread_id = $1
          AND checkpoint_ns = $2
        ORDER BY checkpoint_id DESC
        LIMIT 1
      `,
      [threadId, checkpointNamespace],
    );

    return result.rows[0];
  }

  private async mapCheckpointRowToTuple(
    row: CheckpointRow,
    config: SaverConfig,
  ): Promise<CheckpointTuple> {
    const checkpoint = (await this.serde.loadsTyped(
      "json",
      row.checkpoint,
    )) as Checkpoint;

    if (checkpoint.v < 4 && row.parent_checkpoint_id) {
      await this.migratePendingSends(
        checkpoint,
        row.thread_id,
        row.checkpoint_ns,
        row.parent_checkpoint_id,
      );
    }

    const metadata = (await this.serde.loadsTyped(
      "json",
      row.metadata,
    )) as CheckpointMetadata;
    const pendingWrites = await this.loadPendingWrites(
      row.thread_id,
      row.checkpoint_ns,
      row.checkpoint_id,
    );

    return {
      config,
      checkpoint,
      metadata,
      pendingWrites,
      ...(row.parent_checkpoint_id
        ? {
            parentConfig: {
              configurable: {
                thread_id: row.thread_id,
                checkpoint_ns: row.checkpoint_ns,
                checkpoint_id: row.parent_checkpoint_id,
              },
            },
          }
        : {}),
    };
  }

  private async loadPendingWrites(
    threadId: string,
    checkpointNamespace: string,
    checkpointId: string,
  ): Promise<Array<[string, string, unknown]>> {
    const result = await this.databaseService.query<PendingWriteRow>(
      `
        SELECT
          task_id,
          write_idx,
          channel,
          value
        FROM investigation_runtime_checkpoint_writes
        WHERE thread_id = $1
          AND checkpoint_ns = $2
          AND checkpoint_id = $3
        ORDER BY write_idx ASC, task_id ASC
      `,
      [threadId, checkpointNamespace, checkpointId],
    );

    return Promise.all(
      result.rows.map(async (row) => {
        const value = await this.serde.loadsTyped("json", row.value);

        return [row.task_id, row.channel, value] as [string, string, unknown];
      }),
    );
  }

  private async migratePendingSends(
    mutableCheckpoint: Checkpoint,
    threadId: string,
    checkpointNamespace: string,
    parentCheckpointId: string,
  ): Promise<void> {
    const result = await this.databaseService.query<PendingWriteRow>(
      `
        SELECT
          task_id,
          write_idx,
          channel,
          value
        FROM investigation_runtime_checkpoint_writes
        WHERE thread_id = $1
          AND checkpoint_ns = $2
          AND checkpoint_id = $3
          AND channel = $4
        ORDER BY write_idx ASC, task_id ASC
      `,
      [threadId, checkpointNamespace, parentCheckpointId, TASKS_CHANNEL],
    );
    const pendingSends = await Promise.all(
      result.rows.map((row) => this.serde.loadsTyped("json", row.value)),
    );

    mutableCheckpoint.channel_values ??= {};
    mutableCheckpoint.channel_values[TASKS_CHANNEL] = pendingSends;
    mutableCheckpoint.channel_versions ??= {};
    mutableCheckpoint.channel_versions[TASKS_CHANNEL] =
      Object.keys(mutableCheckpoint.channel_versions).length > 0
        ? maxChannelVersion(...Object.values(mutableCheckpoint.channel_versions))
        : this.getNextVersion(undefined);
  }
}

class InvestigationRuntimeMemorySaver extends MemorySaver {
  async deleteNamespace(
    threadId: string,
    checkpointNamespace: string,
  ): Promise<void> {
    if (this.storage[threadId]) {
      delete this.storage[threadId][checkpointNamespace];

      if (Object.keys(this.storage[threadId]).length === 0) {
        delete this.storage[threadId];
      }
    }

    for (const key of Object.keys(this.writes)) {
      const [writeThreadId, writeCheckpointNamespace] = JSON.parse(key) as [
        string,
        string,
        string,
      ];

      if (
        writeThreadId === threadId &&
        writeCheckpointNamespace === checkpointNamespace
      ) {
        delete this.writes[key];
      }
    }
  }
}

export function createInvestigationRuntimeSaver(
  databaseService: DatabaseService,
): InvestigationRuntimeSaver {
  if (!databaseService.isEnabled()) {
    return new InvestigationRuntimeMemorySaver();
  }

  return new InvestigationRuntimePostgresSaver(databaseService);
}
