import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  CharacterReplyRequest,
  CharacterReplyResponse,
  CharacterReplyTrace,
} from "@detectives/contracts";

type ResolvedCharacterReply = {
  content: string;
  trace: CharacterReplyTrace;
};

const PRIVATE_HOST_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^0\.0\.0\.0$/,
  /^10\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
  /^\[::1\]$/,
  /^169\.254\./,
];

function isPrivateHost(hostname: string): boolean {
  return PRIVATE_HOST_PATTERNS.some((pattern) => pattern.test(hostname));
}

@Injectable()
export class CharacterReplyClient {
  private readonly logger = new Logger(CharacterReplyClient.name);
  private readonly validatedWorkerUrl: string | null;

  constructor(private readonly configService: ConfigService) {
    const raw = this.configService.get<string>("AGENT_WORKER_URL");
    this.validatedWorkerUrl = this.validateWorkerUrl(raw);
  }

  async generateReply(
    request: CharacterReplyRequest,
  ): Promise<ResolvedCharacterReply> {
    const workerUrl = this.validatedWorkerUrl;
    const startedAt = Date.now();

    if (!workerUrl) {
      return this.createApiFallback(request, "worker_disabled", startedAt);
    }

    try {
      const timeoutMs = this.getWorkerTimeoutMs();
      const response = await fetch(`${workerUrl}/reply`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!response.ok) {
        return this.createApiFallback(request, "worker_http_error", startedAt);
      }

      const payload = (await response.json()) as unknown;

      if (!this.isCharacterReplyResponse(payload)) {
        return this.createApiFallback(
          request,
          "worker_invalid_response",
          startedAt,
        );
      }

      return {
        content: payload.content.trim() || request.fallbackResponse,
        trace: {
          ...payload.trace,
          latencyMs: Math.max(payload.trace.latencyMs, Date.now() - startedAt),
        },
      };
    } catch (error) {
      return this.createApiFallback(
        request,
        error instanceof Error && error.name === "TimeoutError"
          ? "worker_timeout"
          : "worker_request_failed",
        startedAt,
      );
    }
  }

  private getWorkerTimeoutMs(): number {
    const rawValue = Number(
      this.configService.get("AGENT_WORKER_TIMEOUT_MS") ?? 18_000,
    );

    if (!Number.isFinite(rawValue) || rawValue <= 0) {
      return 18_000;
    }

    return rawValue;
  }

  private validateWorkerUrl(raw: string | undefined): string | null {
    if (!raw) {
      return null;
    }

    try {
      const parsed = new URL(raw);

      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        this.logger.warn(
          "AGENT_WORKER_URL has unsupported protocol, worker disabled.",
        );
        return null;
      }

      if (isPrivateHost(parsed.hostname)) {
        if (process.env.NODE_ENV === "production") {
          this.logger.warn(
            "AGENT_WORKER_URL points to a private host in production, worker disabled.",
          );
          return null;
        }
      }

      return parsed.origin;
    } catch {
      this.logger.warn("AGENT_WORKER_URL is not a valid URL, worker disabled.");
      return null;
    }
  }

  private createApiFallback(
    request: CharacterReplyRequest,
    reason: CharacterReplyTrace["reason"],
    startedAt: number,
  ): ResolvedCharacterReply {
    return {
      content: request.fallbackResponse,
      trace: {
        origin: "api",
        provider: "none",
        status: "fallback",
        reason,
        latencyMs: Math.max(0, Date.now() - startedAt),
      },
    };
  }

  private isCharacterReplyResponse(
    payload: unknown,
  ): payload is CharacterReplyResponse {
    if (!payload || typeof payload !== "object") {
      return false;
    }

    const candidate = payload as Partial<CharacterReplyResponse>;

    return (
      typeof candidate.content === "string" &&
      Boolean(candidate.trace) &&
      typeof candidate.trace?.origin === "string" &&
      typeof candidate.trace?.provider === "string" &&
      typeof candidate.trace?.status === "string" &&
      typeof candidate.trace?.reason === "string" &&
      typeof candidate.trace?.latencyMs === "number"
    );
  }
}
