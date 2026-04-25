import OpenAI from "openai";
import { CharacterReplyProviderMode, CharacterReplyProviderName } from "@detectives/contracts";

import { LocalReplyProvider } from "./local-provider.js";
import { OpenAIReplyProvider } from "./openai-provider.js";
import { CharacterReplyProvider } from "./providers.js";

export type ReplyProviderMode = CharacterReplyProviderMode;

export type ReplyProviderResolution = {
  provider: CharacterReplyProvider;
  configuredMode: ReplyProviderMode;
  resolvedMode: Exclude<CharacterReplyProviderName, "none">;
  reason: string;
};

function resolveConfiguredMode(): ReplyProviderMode {
  const rawValue = process.env.AI_PROVIDER?.trim().toLowerCase();

  if (rawValue === "local" || rawValue === "openai" || rawValue === "ollama" || rawValue === "auto") {
    return rawValue;
  }

  return "auto";
}

type RemoteProviderConfig = {
  mode: Extract<ReplyProviderMode, "openai" | "ollama">;
  model: string;
  apiKey: string;
  baseURL?: string;
  reason: string;
};

function createRemoteProvider(config: RemoteProviderConfig): ReplyProviderResolution {
  return {
    provider: new OpenAIReplyProvider(
      config.mode,
      new OpenAI({
        apiKey: config.apiKey,
        ...(config.baseURL ? { baseURL: config.baseURL } : {}),
      }),
      config.model,
    ),
    configuredMode: config.mode,
    resolvedMode: config.mode,
    reason: config.reason,
  };
}

export function createReplyProvider(): ReplyProviderResolution {
  const configuredMode = resolveConfiguredMode();
  const apiKey = process.env.OPENAI_API_KEY;
  const model = process.env.OPENAI_MODEL ?? "gpt-5-mini";
  const ollamaBaseURL = process.env.OLLAMA_BASE_URL ?? "http://127.0.0.1:11434/v1";
  const ollamaModel = process.env.OLLAMA_MODEL ?? "qwen3:8b";
  const ollamaApiKey = process.env.OLLAMA_API_KEY ?? "ollama";

  if (configuredMode === "local") {
    return {
      provider: new LocalReplyProvider(),
      configuredMode,
      resolvedMode: "local",
      reason: "AI_PROVIDER=local",
    };
  }

  if (configuredMode === "openai") {
    if (!apiKey) {
      return {
        provider: new LocalReplyProvider(),
        configuredMode,
        resolvedMode: "local",
        reason: "AI_PROVIDER=openai pero falta OPENAI_API_KEY",
      };
    }

    return createRemoteProvider({
      mode: "openai",
      model,
      apiKey,
      reason: `AI_PROVIDER=openai con modelo ${model}`,
    });
  }

  if (configuredMode === "ollama") {
    return createRemoteProvider({
      mode: "ollama",
      model: ollamaModel,
      apiKey: ollamaApiKey,
      baseURL: ollamaBaseURL,
      reason: `AI_PROVIDER=ollama con modelo ${ollamaModel} en ${ollamaBaseURL}`,
    });
  }

  if (apiKey) {
    return {
      ...createRemoteProvider({
        mode: "openai",
        model,
        apiKey,
        reason: `AI_PROVIDER=auto y OPENAI_API_KEY presente, usando ${model}`,
      }),
      configuredMode,
    };
  }

  return {
    provider: new LocalReplyProvider(),
    configuredMode,
    resolvedMode: "local",
    reason: "AI_PROVIDER=auto sin OPENAI_API_KEY",
  };
}
