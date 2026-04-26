import {
  CharacterReplyReason,
  CharacterReplyRequest,
  CharacterReplyResponse,
  CharacterReplyTrace,
} from "@detectives/contracts";

import { ReplyProviderResolution } from "./provider-factory.js";
import { normalizeReply } from "./local-reply.js";
import { secureReplyWithTrace } from "./security.js";

type GraphInput = {
  request: CharacterReplyRequest;
  replyPlan: string;
  replyText: string;
};

type GraphResult = {
  replyPlan: string;
  replyText: string;
};

export type InvestigationGraph = {
  invoke(
    input: GraphInput,
    options: {
      configurable: {
        thread_id: string;
      };
    },
  ): Promise<GraphResult>;
};

const DEFAULT_PROVIDER_TIMEOUT_MS = 15_000;

class ProviderTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderTimeoutError";
  }
}

function elapsedSince(startedAt: number): number {
  return Math.max(0, Date.now() - startedAt);
}

function createTrace(
  providerResolution: ReplyProviderResolution,
  status: CharacterReplyTrace["status"],
  reason: CharacterReplyReason,
  latencyMs: number,
): CharacterReplyTrace {
  return {
    origin: "worker",
    provider: providerResolution.resolvedMode,
    configuredProviderMode: providerResolution.configuredMode,
    status,
    reason,
    latencyMs,
  };
}

function withTimeout<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return operation;
  }

  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new ProviderTimeoutError(`Reply provider timed out after ${timeoutMs}ms.`));
    }, timeoutMs);

    operation.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export function getProviderTimeoutMs(): number {
  const rawValue = Number(process.env.AI_PROVIDER_TIMEOUT_MS ?? DEFAULT_PROVIDER_TIMEOUT_MS);

  if (!Number.isFinite(rawValue) || rawValue <= 0) {
    return DEFAULT_PROVIDER_TIMEOUT_MS;
  }

  return rawValue;
}

export function buildWorkerFallbackResponse(
  request: CharacterReplyRequest,
  providerResolution: ReplyProviderResolution,
  reason: Extract<CharacterReplyReason, "worker_internal_error">,
  startedAt = Date.now(),
): CharacterReplyResponse {
  return {
    content: request.fallbackResponse,
    trace: createTrace(providerResolution, "fallback", reason, elapsedSince(startedAt)),
  };
}

export async function resolveCharacterReply(
  request: CharacterReplyRequest,
  graph: InvestigationGraph,
  providerResolution: ReplyProviderResolution,
  providerTimeoutMs = getProviderTimeoutMs(),
): Promise<CharacterReplyResponse> {
  const startedAt = Date.now();
  const graphResult = await graph.invoke(
    {
      request,
      replyPlan: "",
      replyText: "",
    },
    {
      configurable: {
        thread_id: `${request.sessionId}:${request.character.id}`,
      },
    },
  );

  let replyText = graphResult.replyText;
  let trace = createTrace(providerResolution, "generated", "generated", 0);

  if (providerResolution.provider.name === "local") {
    replyText = await providerResolution.provider.generateReply({
      request,
      replyPlan: graphResult.replyPlan,
      fallbackReply: graphResult.replyText,
    });
    trace = createTrace(
      providerResolution,
      "fallback",
      "local_provider",
      elapsedSince(startedAt),
    );
  } else {
    try {
      replyText = await withTimeout(
        providerResolution.provider.generateReply({
          request,
          replyPlan: graphResult.replyPlan,
          fallbackReply: graphResult.replyText,
        }),
        providerTimeoutMs,
      );
      trace = createTrace(providerResolution, "generated", "generated", elapsedSince(startedAt));
    } catch (error) {
      replyText = graphResult.replyText;
      trace = createTrace(
        providerResolution,
        "fallback",
        error instanceof ProviderTimeoutError ? "provider_timeout" : "provider_error",
        elapsedSince(startedAt),
      );
    }
  }

  const securedReply = secureReplyWithTrace(
    request,
    normalizeReply(replyText) || graphResult.replyText,
  );
  const latencyMs = elapsedSince(startedAt);

  if (securedReply.reason === "guardrail_refusal") {
    console.warn(
      JSON.stringify({
        event: "worker.guardrail.refusal",
        timestamp: new Date().toISOString(),
        caseId: request.caseId,
        sessionId: request.sessionId,
        characterId: request.character.id,
        guardrailKind: securedReply.guardrail?.kind ?? "unknown",
        ...(securedReply.guardrail?.matchedTerm
          ? { matchedTerm: securedReply.guardrail.matchedTerm }
          : {}),
      }),
    );
  }

  return {
    content: securedReply.content,
    trace:
      securedReply.reason === "generated"
        ? {
            ...trace,
            latencyMs,
          }
        : {
            ...trace,
            status: "fallback",
            reason: securedReply.reason,
            latencyMs,
          },
  };
}
