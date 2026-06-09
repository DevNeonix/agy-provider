import type { StoragePort } from "../../core/ports/storage.port.js";
import type { OAuthAdapter } from "../../adapters/oauth.adapter.js";
import type { AntigravityAdapter } from "../../adapters/antigravity.adapter.js";
import type { AntigravityRequestBody, AntigravityResponse } from "../../core/domain/types.js";
import { ANTIGRAVITY_BASE, DEFAULT_PROJECT_ID } from "../../core/domain/constants.js";
import { resolveModelId } from "./config.js";

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta";

export function isGenerativeLanguageRequest(input: string | URL | Request): boolean {
  let host = "";
  if (typeof input === "string") {
    try { host = new URL(input).hostname; } catch { host = input; }
  } else if (input instanceof URL) {
    host = input.hostname;
  } else if (input instanceof Request) {
    try { host = new URL(input.url).hostname; } catch { host = "unknown"; }
  }
  return host === "generativelanguage.googleapis.com" || host.includes("generativelanguage");
}

function readRequestBody(req: Request): Promise<string> {
  return req.text().catch(() => "");
}

export function createLoaderHook(
  storage: StoragePort,
  oauth: OAuthAdapter,
  antigravity: AntigravityAdapter,
) {
  return async (
    _url: string | URL | Request,
    _init?: RequestInit,
    _model?: string,
    _providerOptions?: Record<string, unknown>,
  ): Promise<Response> => {
    let model = "gemini-3-flash";
    let bodyText = "";

    if (typeof _url === "string") {
      try {
        const urlObj = new URL(_url);
        model = urlObj.pathname.split("/").pop() || "gemini-3-flash";
      } catch {
        model = _url;
      }
    }

    if (_url instanceof Request) {
      model = _url.headers.get("model") || "gemini-3-flash";
      bodyText = await readRequestBody(_url);
    } else {
      bodyText = _init?.body as string || "";
    }

    if (_init?.body && typeof _init.body === "string") {
      bodyText = _init.body;
    }

    let parsed: any;
    try { parsed = JSON.parse(bodyText); } catch { parsed = null; }
    if (parsed?.model) model = parsed.model;
    if (_model) model = _model;

    const resolvedModel = resolveModelId(model);

    const auth = storage.readAuth();
    if (!auth) {
      return new Response(JSON.stringify({ error: { message: "Not authenticated. Run `opencode auth login`." } }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      });
    }

    const now = Date.now();
    if (auth.expires <= now + 60_000 && auth.refresh) {
      const refreshed = await oauth.refreshToken(auth.refresh);
      auth.access = refreshed.access;
      auth.expires = refreshed.expires;
      storage.writeAuth(auth);
    }

    const projectId = await antigravity.discoverProjectId(auth.access);

    const agyBody: AntigravityRequestBody = {
      project: projectId,
      model: resolvedModel,
      request: parseGeminiRequest(parsed || bodyText),
      userAgent: "antigravity/1.19.4",
      requestId: crypto.randomUUID(),
    };

    const resp = await antigravity.generateContent(auth.access, projectId, agyBody);
    const openAIResponse = toOpenAIResponse(resp, resolvedModel);
    return Response.json(openAIResponse);
  };
}

function parseGeminiRequest(geminiPayload: any): any {
  const result: any = {};

  if (geminiPayload && typeof geminiPayload === "object") {
    if (geminiPayload.contents) {
      result.contents = geminiPayload.contents;
    }
    if (geminiPayload.systemInstruction) {
      result.systemInstruction = geminiPayload.systemInstruction;
    }
    if (geminiPayload.generationConfig) {
      result.generationConfig = geminiPayload.generationConfig;
    }
  }

  return result;
}

function toOpenAIResponse(ag: AntigravityResponse, model: string): any {
  if (ag.response) {
    const resp = ag.response;
    const text = resp.candidates?.[0]?.content?.parts
      ?.filter((p: any) => p.text)
      .map((p: any) => p.text)
      .join("") || "";
    const finishReason = mapFinishReason(resp.candidates?.[0]?.finishReason);

    return {
      id: `chatcmpl-agy-${Date.now()}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [{
        index: 0,
        message: { role: "assistant", content: text },
        finish_reason: finishReason,
      }],
      usage: {
        prompt_tokens: resp.usageMetadata?.promptTokenCount || 0,
        completion_tokens: resp.usageMetadata?.candidatesTokenCount || 0,
        total_tokens: resp.usageMetadata?.totalTokenCount || 0,
      },
    };
  }

  const text = ag.candidates?.[0]?.content?.parts
    ?.filter((p: any) => p.text)
    .map((p: any) => p.text)
    .join("") || "";
  const finishReason = mapFinishReason(ag.candidates?.[0]?.finishReason);

  return {
    id: `chatcmpl-agy-${Date.now()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{
      index: 0,
      message: { role: "assistant", content: text },
      finish_reason: finishReason,
    }],
    usage: {
      prompt_tokens: ag.usageMetadata?.promptTokenCount || 0,
      completion_tokens: ag.usageMetadata?.candidatesTokenCount || 0,
      total_tokens: ag.usageMetadata?.totalTokenCount || 0,
    },
  };
}

function mapFinishReason(reason?: string): string {
  switch (reason) {
    case "STOP": return "stop";
    case "MAX_TOKENS": return "length";
    case "SAFETY": return "content_filter";
    default: return "stop";
  }
}
