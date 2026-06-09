import type { ModelEntry } from "../../core/domain/types.js";
import { DEPRECATED_MODELS } from "../../core/domain/constants.js";

const MODELS: ModelEntry[] = [
  { id: "gemini-3.5-flash-low", apiModel: "gemini-3-flash", name: "Gemini 3.5 Flash (Low)", context: 1_000_000, output: 8_192 },
  { id: "gemini-3.5-flash-medium", apiModel: "gemini-3-flash", name: "Gemini 3.5 Flash (Medium)", context: 1_000_000, output: 8_192 },
  { id: "gemini-3.5-flash-high", apiModel: "gemini-3-flash", name: "Gemini 3.5 Flash (High)", context: 1_000_000, output: 8_192 },
  { id: "gemini-3.1-pro-low", apiModel: "gemini-3-pro", name: "Gemini 3.1 Pro (Low)", context: 2_000_000, output: 8_192 },
  { id: "gemini-3.1-pro-high", apiModel: "gemini-pro-agent", name: "Gemini 3.1 Pro (High)", context: 2_000_000, output: 8_192 },
  { id: "claude-sonnet-4.6", apiModel: "claude-sonnet-4-6", name: "Claude Sonnet 4.6 (Thinking)", context: 200_000, output: 8_192, isThinking: true },
  { id: "claude-opus-4.6", apiModel: "claude-opus-4-6", name: "Claude Opus 4.6 (Thinking)", context: 200_000, output: 8_192, isThinking: true },
  { id: "gpt-oss-120b", apiModel: "gpt-oss-120b", name: "GPT-OSS 120B (Medium)", context: 128_000, output: 4_096 },
];

export function resolveModelId(modelId: string): string {
  return DEPRECATED_MODELS[modelId] || modelId;
}

function buildModelDefinition(m: ModelEntry) {
  return {
    id: m.id,
    providerID: "agy",
    api: {
      id: m.apiModel,
      npm: "",
    },
    name: m.name,
    capabilities: {
      temperature: true,
      reasoning: m.isThinking || false,
      attachment: true,
      toolcall: true,
      input: { text: true, audio: false, image: true, video: false, pdf: true },
      output: { text: true, audio: false, image: false, video: false, pdf: false },
    },
    cost: { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit: { context: m.context, output: m.output },
    options: {},
    headers: {},
  };
}

export function buildAllModels(): Record<string, unknown> {
  const models: Record<string, unknown> = {};
  for (const m of MODELS) models[m.id] = buildModelDefinition(m);
  return models;
}
