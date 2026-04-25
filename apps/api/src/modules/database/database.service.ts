import { Injectable, OnModuleDestroy } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  private readonly pool?: Pool;

  constructor(private readonly configService: ConfigService) {
    const connectionString = this.configService.get<string>("DATABASE_URL");

    if (connectionString) {
      this.pool = new Pool({
        connectionString,
        statement_timeout: 30_000,
        idleTimeoutMillis: 30_000,
      });
    }
  }

  isEnabled(): boolean {
    return Boolean(this.pool);
  }

  async query<Row extends QueryResultRow>(
    statement: string,
    values: unknown[] = [],
  ): Promise<QueryResult<Row>> {
    if (!this.pool) {
      throw new Error("DATABASE_URL is not configured.");
    }

    return this.pool.query<Row>(statement, values);
  }

  async withTransaction<T>(
    callback: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    if (!this.pool) {
      throw new Error("DATABASE_URL is not configured.");
    }

    const client = await this.pool.connect();

    try {
      await client.query("SET LOCAL statement_timeout = '30s'");
      await client.query("BEGIN");
      const result = await callback(client);
      await client.query("COMMIT");

      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool?.end();
  }
}
