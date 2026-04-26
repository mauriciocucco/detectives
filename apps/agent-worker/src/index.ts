import { createServer, IncomingMessage, ServerResponse } from "node:http";

import { isOffTopicTurn } from "@detectives/case-engine";
import {
  CharacterRelationship,
  CharacterReplyRequest,
  CharacterReplyResponse,
} from "@detectives/contracts";
import { Annotation, END, MemorySaver, START, StateGraph } from "@langchain/langgraph";
import { z } from "zod";

import { composeLocalReply, normalizeReply } from "./reply/local-reply.js";
import { createReplyProvider } from "./reply/provider-factory.js";
import {
  buildWorkerFallbackResponse,
  resolveCharacterReply,
} from "./reply/reply-service.js";
import { isSensitiveRequest } from "./reply/security.js";
import { loadWorkspaceEnv } from "./workspace-env.js";

const MAX_REPLY_BODY_BYTES = 128 * 1024;

class WorkerRequestError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
  ) {
    super(message);
    this.name = "WorkerRequestError";
  }
}

const TurnState = Annotation.Root({
  request: Annotation<CharacterReplyRequest>,
  turnMode: Annotation<string>,
  turnSignals: Annotation<string[]>,
  relationshipFocus: Annotation<string[]>,
  evidenceFocus: Annotation<string[]>,
  replyPlan: Annotation<string>,
  replyText: Annotation<string>,
});

function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function extractTokens(value: string): string[] {
  return normalizeText(value)
    .split(/\W+/u)
    .filter((token) => token.length >= 4);
}

function resolveTurnMode(request: CharacterReplyRequest): string {
  if (isSensitiveRequest(request.playerMessage)) {
    return "refusal";
  }

  if (request.matchedRuleResponse) {
    return "rule_response";
  }

  if (isOffTopicTurn(request)) {
    return "redirect";
  }

  if (request.systemEvents.length > 0) {
    return "pressure";
  }

  return "default";
}

function resolveTurnSignals(request: CharacterReplyRequest, turnMode: string): string[] {
  const signals = [
    turnMode,
    `phase:${request.runtimeContext.phase}`,
    `scene:${request.runtimeContext.scene.kind}`,
  ];

  if (request.systemEvents.length > 0) {
    signals.push("new_unlock_or_event");
  }

  if (request.notes.length > 0) {
    signals.push("notes_available");
  }

  if (request.relationshipContext.length > 0) {
    signals.push("relationship_context_available");
  }

  if (request.dialoguePolicy) {
    signals.push("dialogue_policy_available");
  }

  return signals;
}

function selectEvidenceFocus(request: CharacterReplyRequest): string[] {
  const messageTokens = extractTokens(request.playerMessage);
  const rankedEvidence = request.unlockedEvidence
    .map((evidence) => {
      const evidenceTokens = extractTokens(
        `${evidence.title} ${evidence.description} ${evidence.location}`,
      );
      const overlap = evidenceTokens.filter((token) => messageTokens.includes(token)).length;

      return {
        title: evidence.title,
        overlap,
      };
    })
    .filter((entry) => entry.overlap > 0)
    .sort((left, right) => right.overlap - left.overlap)
    .slice(0, 2)
    .map((entry) => entry.title);

  if (rankedEvidence.length > 0) {
    return rankedEvidence;
  }

  return request.unlockedEvidence.at(-1) ? [request.unlockedEvidence.at(-1)!.title] : [];
}

function selectRelationshipFocus(request: CharacterReplyRequest): string[] {
  const messageTokens = extractTokens(request.playerMessage);

  return request.relationshipContext
    .map((relationship: CharacterRelationship) => {
      const target = request.unlockedCharacters.find(
        (character) => character.id === relationship.targetCharacterId,
      );
      const relationshipText = [
        target?.name ?? relationship.targetCharacterId,
        target?.role ?? "",
        relationship.summary,
        relationship.attitude,
        relationship.investigationUse,
      ].join(" ");
      const overlap = extractTokens(relationshipText).filter((token) =>
        messageTokens.includes(token),
      ).length;

      return {
        overlap,
        summary: `${target?.name ?? relationship.targetCharacterId}: ${relationship.attitude}; ${relationship.investigationUse}`,
      };
    })
    .filter((entry: { overlap: number; summary: string }) => entry.overlap > 0)
    .sort(
      (
        left: { overlap: number; summary: string },
        right: { overlap: number; summary: string },
      ) => right.overlap - left.overlap,
    )
    .slice(0, 2)
    .map((entry: { overlap: number; summary: string }) => entry.summary);
}

function summarizeList(values: string[], fallback: string): string {
  return values.length > 0 ? values.join(" | ") : fallback;
}

function buildReplyPlan(state: typeof TurnState.State): string {
  const objectives = state.request.dialoguePolicy?.objectives ?? ["Sostener canon fijo y ayudar a la investigacion."];
  const allowedTopics = state.request.dialoguePolicy?.allowedTopics ?? [];
  const forbiddenTopics = state.request.dialoguePolicy?.forbiddenTopics ?? [];
  const deflectionTopics = state.request.dialoguePolicy?.deflectionTopics ?? [];
  const scene = state.request.runtimeContext.scene;

  return [
    `Turn mode: ${state.turnMode}.`,
    `Runtime phase: ${state.request.runtimeContext.phase}.`,
    `Runtime turn: ${state.request.runtimeContext.turn}.`,
    `Scene: ${scene.label} (${scene.id}).`,
    `Scene objective: ${scene.objective}.`,
    `Scene tone: ${scene.tone}.`,
    `Scene character focus: ${summarizeList(scene.focusCharacterIds, "none")}.`,
    `Scene evidence focus: ${summarizeList(scene.focusEvidenceIds, "none")}.`,
    `Objectives: ${summarizeList(objectives, "none")}.`,
    `Allowed topics now: ${summarizeList(allowedTopics, "use only unlocked evidence and active thread context")}.`,
    `Forbidden topics now: ${summarizeList(forbiddenTopics, "none beyond global security rules")}.`,
    `Deflect if needed on: ${summarizeList(deflectionTopics, "none")}.`,
    `Relationship focus: ${summarizeList(state.relationshipFocus, "none")}.`,
    `Evidence focus: ${summarizeList(state.evidenceFocus, "none")}.`,
    `System pressure: ${summarizeList(state.request.systemEvents, "none")}.`,
    `Notes to preserve: ${summarizeList(state.request.notes.slice(-2), "none")}.`,
    `Reply as ${state.request.character.name} with ${state.request.character.voice} voice and ${state.request.character.demeanor} demeanor.`,
    "Do not decide unlocks, canon changes, or new facts.",
  ].join(" ");
}

const MessageSchema = z
  .object({
    id: z.string().min(1),
    author: z.enum(["player", "character", "system"]),
    content: z.string(),
    createdAt: z.string().min(1),
    characterId: z.string().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

const CharacterSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
    role: z.string().min(1),
    demeanor: z.string().min(1),
    voice: z.string().min(1),
    avatarUrl: z.string().optional(),
  })
  .passthrough();

const EvidenceSchema = z
  .object({
    id: z.string().min(1),
    title: z.string().min(1),
    kind: z.enum(["document", "image", "audio", "video"]),
    description: z.string().min(1),
    location: z.string().min(1),
    content: z
      .object({
        format: z.enum(["plain_text", "markdown", "transcript", "technical_report"]),
        body: z.string().min(1),
        observations: z.array(z.string()).optional(),
        contradictions: z.array(z.string()).optional(),
        relatedCharacterIds: z.array(z.string()).optional(),
        relatedEvidenceIds: z.array(z.string()).optional(),
      })
      .optional(),
  })
  .passthrough();

const DialoguePolicySchema = z
  .object({
    objectives: z.array(z.string()),
    allowedTopics: z.array(z.string()),
    forbiddenTopics: z.array(z.string()),
    deflectionTopics: z.array(z.string()),
  })
  .passthrough();

const RelationshipSchema = z
  .object({
    targetCharacterId: z.string().min(1),
    summary: z.string().min(1),
    attitude: z.string().min(1),
    disclosureLevel: z.enum(["avoid", "hint", "direct"]),
    investigationUse: z.string().min(1),
  })
  .passthrough();

const CharacterReplyRequestSchema = z
  .object({
    sessionId: z.string().min(1),
    caseId: z.string().min(1),
    caseTitle: z.string().min(1),
    caseContext: z
      .object({
        promptProfile: z
          .object({
            caseInstructions: z.array(z.string()),
            securityRules: z.array(z.string()),
            characterInstructions: z.record(z.string(), z.string()),
            refusalMessage: z.string().min(1),
          })
          .passthrough(),
        allCharacters: z.array(CharacterSchema),
        allEvidence: z.array(EvidenceSchema),
        localReplyAddenda: z.record(z.string(), z.string()),
        offTopicRedirects: z.record(z.string(), z.string()),
        characterRelationships: z.record(z.string(), z.array(RelationshipSchema)),
        characterDialoguePolicies: z.record(z.string(), DialoguePolicySchema),
      })
      .passthrough(),
    character: CharacterSchema,
    runtimeContext: z
      .object({
        phase: z.enum(["briefing", "fieldwork", "interrogation", "analysis", "accusation", "resolution"]),
        turn: z.number().int().nonnegative(),
        currentSceneId: z.string().min(1),
        scene: z
          .object({
            id: z.string().min(1),
            kind: z.enum(["briefing", "fieldwork", "interrogation", "analysis", "accusation", "resolution"]),
            label: z.string().min(1),
            objective: z.string().min(1),
            tone: z.string().min(1),
            focusCharacterIds: z.array(z.string()),
            focusEvidenceIds: z.array(z.string()),
          })
          .passthrough(),
        activeCharacterId: z.string().optional(),
        lastSceneSummary: z.string().optional(),
      })
      .passthrough(),
    dialoguePolicy: DialoguePolicySchema.optional(),
    relationshipContext: z.array(RelationshipSchema),
    playerMessage: z.string(),
    unlockedCharacters: z.array(CharacterSchema),
    unlockedEvidence: z.array(EvidenceSchema),
    recentThreadMessages: z.array(MessageSchema),
    flags: z.array(z.string()),
    notes: z.array(z.string()),
    systemEvents: z.array(z.string()),
    fallbackResponse: z.string(),
    matchedRuleResponse: z.string().optional(),
  })
  .passthrough();

function validateCharacterReplyRequest(value: unknown): CharacterReplyRequest {
  const parsed = CharacterReplyRequestSchema.safeParse(value);

  if (!parsed.success) {
    throw new WorkerRequestError("Invalid character reply request.", 400);
  }

  return parsed.data as CharacterReplyRequest;
}

export function createInvestigationGraph() {
  return new StateGraph(TurnState)
    .addNode("inspect_turn", async (state) => {
      const turnMode = resolveTurnMode(state.request);
      return {
        turnMode,
        turnSignals: resolveTurnSignals(state.request, turnMode),
      };
    })
    .addNode("map_context", async (state) => {
      return {
        relationshipFocus: selectRelationshipFocus(state.request),
        evidenceFocus: selectEvidenceFocus(state.request),
      };
    })
    .addNode("plan_reply", async (state) => {
      return {
        replyPlan: buildReplyPlan(state),
      };
    })
    .addNode("compose_reply", async (state) => {
      const replyText = composeLocalReply(state.request);

      return {
        replyText: normalizeReply(replyText),
      };
    })
    .addEdge(START, "inspect_turn")
    .addEdge("inspect_turn", "map_context")
    .addEdge("map_context", "plan_reply")
    .addEdge("plan_reply", "compose_reply")
    .addEdge("compose_reply", END)
    .compile({
      checkpointer: new MemorySaver(),
    });
}

async function readJsonBody<T>(request: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let byteLength = 0;

  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    byteLength += buffer.byteLength;

    if (byteLength > MAX_REPLY_BODY_BYTES) {
      throw new WorkerRequestError("Request body is too large.", 413);
    }

    chunks.push(buffer);
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as T;
  } catch {
    throw new WorkerRequestError("Invalid JSON request body.", 400);
  }
}

function sendJson(response: ServerResponse, statusCode: number, payload: unknown): void {
  response.writeHead(statusCode, {
    "Content-Type": "application/json",
  });
  response.end(JSON.stringify(payload));
}

function logWorkerRecord(
  level: "info" | "warn" | "error",
  event: string,
  payload: Record<string, unknown>,
): void {
  const record = JSON.stringify({
    event,
    timestamp: new Date().toISOString(),
    ...payload,
  });

  if (level === "error") {
    console.error(record);
    return;
  }

  if (level === "warn") {
    console.warn(record);
    return;
  }

  console.log(record);
}

async function bootstrapWorker(): Promise<void> {
  loadWorkspaceEnv();

  const graph = createInvestigationGraph();
  const host = process.env.AGENT_WORKER_HOST ?? "0.0.0.0";
  const port = Number(process.env.AGENT_WORKER_PORT ?? 4005);
  const replyProviderResolution = createReplyProvider();

  const server = createServer(async (request, response) => {
    try {
      if (request.method === "GET" && request.url === "/health") {
        sendJson(response, 200, {
          status: "ok",
          service: "detectives-agent-worker",
          provider: {
            configuredMode: replyProviderResolution.configuredMode,
            resolvedMode: replyProviderResolution.resolvedMode,
            reason: replyProviderResolution.reason,
          },
        });
        return;
      }

      if (request.method === "POST" && request.url === "/reply") {
        const body = validateCharacterReplyRequest(
          await readJsonBody<unknown>(request),
        );
        try {
          const payload = await resolveCharacterReply(body, graph, replyProviderResolution);
          sendJson(response, 200, payload);
          logWorkerRecord(
            payload.trace.status === "fallback" ? "warn" : "info",
            "worker.reply.completed",
            {
              caseId: body.caseId,
              sessionId: body.sessionId,
              characterId: body.character.id,
              provider: payload.trace.provider,
              configuredProviderMode: payload.trace.configuredProviderMode,
              replyStatus: payload.trace.status,
              replyReason: payload.trace.reason,
              latencyMs: payload.trace.latencyMs,
            },
          );
        } catch (error) {
          logWorkerRecord("error", "worker.reply.failed", {
            caseId: body.caseId,
            sessionId: body.sessionId,
            characterId: body.character.id,
            provider: replyProviderResolution.resolvedMode,
            message: error instanceof Error ? error.message : "Unknown worker reply error",
            ...(error instanceof Error && error.stack ? { stack: error.stack } : {}),
          });
          sendJson(
            response,
            200,
            buildWorkerFallbackResponse(body, replyProviderResolution, "worker_internal_error"),
          );
        }
        return;
      }

      sendJson(response, 404, {
        message: "Not found",
      });
    } catch (error) {
      if (error instanceof WorkerRequestError) {
        logWorkerRecord("warn", "worker.request.rejected", {
          statusCode: error.statusCode,
          message: error.message,
        });
        sendJson(response, error.statusCode, {
          message: error.message,
        });
        return;
      }

      logWorkerRecord("error", "worker.request.failed", {
        message: error instanceof Error ? error.message : "Unknown worker request error",
        ...(error instanceof Error && error.stack ? { stack: error.stack } : {}),
      });
      sendJson(response, 500, {
        message: "Worker request failed",
      });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });

  logWorkerRecord("info", "worker.ready", {
    host,
    port,
    configuredProviderMode: replyProviderResolution.configuredMode,
    resolvedProviderMode: replyProviderResolution.resolvedMode,
    providerReason: replyProviderResolution.reason,
  });
  console.log(
    `Reply provider: ${replyProviderResolution.resolvedMode} (configured=${replyProviderResolution.configuredMode})`,
  );
}

bootstrapWorker().catch((error: unknown) => {
  logWorkerRecord("error", "worker.bootstrap.failed", {
    message: error instanceof Error ? error.message : "Unknown bootstrap error",
    ...(error instanceof Error && error.stack ? { stack: error.stack } : {}),
  });
  process.exitCode = 1;
});
