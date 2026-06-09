import { exec } from "node:child_process";
import { createServer, type Server } from "node:http";
import { randomBytes } from "node:crypto";
import type {
  PluginResult,
  AuthMethod,
  OAuthAuthorizationResult,
  LoaderResult,
  GetAuth,
  Provider,
  PluginContext,
  AuthDetails,
} from "@opencode-ai/plugin";
import { tool } from "@opencode-ai/plugin";
import { resolveModelId } from "./hooks/config.js";
import type { AntigravityRequestBody, AntigravityResponse } from "../core/domain/types.js";
import {
  ANTIGRAVITY_BASE,
  DEFAULT_PROJECT_ID,
  ANTIGRAVITY_HEADERS,
  GEMINI_CLI_HEADERS,
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  REDIRECT_URI,
  AUTH_PORT,
  SCOPES,
} from "../core/domain/constants.js";

function isOAuthAuth(auth: AuthDetails | null): auth is AuthDetails & { type: "oauth" } {
  return auth != null && auth.type === "oauth";
}

function isGenerativeLanguageRequest(input: string | URL | Request): boolean {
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

function toUrlString(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function openBrowser(url: string): void {
  const platform = process.platform;
  const cmd = platform === "darwin" ? "open" : platform === "win32" ? "rundll32" : "xdg-open";
  const args = platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url];
  exec(cmd + " " + args.map(a => `"${a}"`).join(" "), { stdio: "ignore" });
}

function base64URLEncode(buffer: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(buffer)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function encodeState(payload: { verifier: string; projectId: string }): string {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

async function generatePKCE(): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64URLEncode(randomBytes(64).buffer);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64URLEncode(hash) };
}

function buildAuthorizationUrl(pkce: { challenge: string }, state: string): string {
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", GOOGLE_CLIENT_ID);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("redirect_uri", REDIRECT_URI);
  url.searchParams.set("scope", SCOPES.join(" "));
  url.searchParams.set("code_challenge", pkce.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  return url.toString();
}

async function exchangeCode(code: string, verifier: string): Promise<{
  type: "success" | "failed";
  refresh?: string;
  access?: string;
  expires?: number;
  email?: string;
  projectId?: string;
  error?: string;
}> {
  const body = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    client_secret: GOOGLE_CLIENT_SECRET,
    code,
    grant_type: "authorization_code",
    redirect_uri: REDIRECT_URI,
    code_verifier: verifier,
  });

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });

  if (!res.ok) {
    const err = await res.text();
    return { type: "failed", error: err };
  }

  const data: any = await res.json();
  if (!data.refresh_token) return { type: "failed", error: "No refresh token" };

  let email: string | undefined;
  try {
    const userRes = await fetch("https://www.googleapis.com/oauth2/v1/userinfo?alt=json", {
      headers: { Authorization: `Bearer ${data.access_token}` },
    });
    if (userRes.ok) {
      const userData: any = await userRes.json();
      email = userData.email;
    }
  } catch {}

  let projectId = "";
  try {
    const loadRes = await fetch(`${ANTIGRAVITY_BASE}/v1internal:loadCodeAssist`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${data.access_token}`,
        "Content-Type": "application/json",
        ...GEMINI_CLI_HEADERS,
      },
      body: JSON.stringify({
        metadata: { ideType: "ANTIGRAVITY", platform: "PLATFORM_UNSPECIFIED", pluginType: "GEMINI" },
      }),
    });
    if (loadRes.ok) {
      const loadData: any = await loadRes.json();
      projectId = loadData.cloudaicompanionProject || "";
    }
  } catch {}

  return {
    type: "success",
    refresh: `${data.refresh_token}|${projectId}`,
    access: data.access_token,
    expires: Date.now() + data.expires_in * 1000,
    email,
    projectId,
  };
}

function parseGeminiRequest(openAIPayload: any): any {
  const result: any = {};

  if (!openAIPayload || typeof openAIPayload !== "object") return result;

  // Already in Gemini format
  if (openAIPayload.contents) {
    result.contents = openAIPayload.contents;
    if (openAIPayload.systemInstruction) result.systemInstruction = openAIPayload.systemInstruction;
    if (openAIPayload.generationConfig) result.generationConfig = openAIPayload.generationConfig;
    return result;
  }

  // Convert OpenAI messages format to Gemini contents format
  if (openAIPayload.messages && Array.isArray(openAIPayload.messages)) {
    const contents: any[] = [];
    let systemInstruction: any = null;

    for (const msg of openAIPayload.messages) {
      if (msg.role === "system") {
        systemInstruction = { parts: [{ text: typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content) }] };
        continue;
      }

      const role = msg.role === "assistant" ? "model" : "user";
      let parts: any[] = [];

      if (typeof msg.content === "string") {
        parts = [{ text: msg.content }];
      } else if (Array.isArray(msg.content)) {
        parts = msg.content.map((p: any) => {
          if (p.type === "text") return { text: p.text };
          if (p.type === "image_url") return { inlineData: { mimeType: "image/jpeg", data: p.image_url?.url || "" } };
          return { text: JSON.stringify(p) };
        });
      } else if (msg.content) {
        parts = [{ text: JSON.stringify(msg.content) }];
      }

      contents.push({ role, parts });
    }

    if (contents.length > 0) result.contents = contents;
    if (systemInstruction) result.systemInstruction = systemInstruction;
  }

  // Convert OpenAI generation config
  if (openAIPayload.temperature || openAIPayload.max_tokens || openAIPayload.top_p) {
    result.generationConfig = {};
    if (openAIPayload.temperature) result.generationConfig.temperature = openAIPayload.temperature;
    if (openAIPayload.max_tokens) result.generationConfig.maxOutputTokens = openAIPayload.max_tokens;
    if (openAIPayload.top_p) result.generationConfig.topP = openAIPayload.top_p;
    if (openAIPayload.stop) result.generationConfig.stopSequences = Array.isArray(openAIPayload.stop) ? openAIPayload.stop : [openAIPayload.stop];
  }

  return result;
}

function toOpenAIResponse(ag: AntigravityResponse, model: string): any {
  const candidates = ag.response?.candidates || ag.candidates;
  const usageMeta = ag.response?.usageMetadata || ag.usageMetadata;
  const text = candidates?.[0]?.content?.parts
    ?.filter((p: any) => p.text)
    .map((p: any) => p.text)
    .join("") || "";
  const finishReason = mapFinishReason(candidates?.[0]?.finishReason);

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
      prompt_tokens: usageMeta?.promptTokenCount || 0,
      completion_tokens: usageMeta?.candidatesTokenCount || 0,
      total_tokens: usageMeta?.totalTokenCount || 0,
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

interface OAuthCallbackResult {
  code: string;
  state: string;
}

function startOAuthServer(timeoutMs: number = 5 * 60 * 1000): {
  waitForCallback: () => Promise<OAuthCallbackResult>;
  close: () => void;
} {
  let settled = false;
  let resolveCallback: (result: OAuthCallbackResult) => void;
  let rejectCallback: (error: Error) => void;
  let timeoutHandle: NodeJS.Timeout;
  let server: Server;

  const callbackPromise = new Promise<OAuthCallbackResult>((resolve, reject) => {
    resolveCallback = (result: OAuthCallbackResult) => {
      if (settled) return;
      settled = true;
      if (timeoutHandle) clearTimeout(timeoutHandle);
      resolve(result);
    };
    rejectCallback = (error: Error) => {
      if (settled) return;
      settled = true;
      if (timeoutHandle) clearTimeout(timeoutHandle);
      reject(error);
    };
  });

  timeoutHandle = setTimeout(() => {
    rejectCallback(new Error("Timed out waiting for OAuth callback"));
  }, timeoutMs);
  timeoutHandle.unref?.();

  const successResponse = `<!DOCTYPE html>
<html>
<head><title>Authenticated</title></head>
<body style="font-family:system-ui;display:flex;justify-content:center;align-items:center;height:100vh;margin:0;background:#f5f5f5">
  <div style="text-align:center;padding:3rem;background:white;border-radius:16px;box-shadow:0 4px 12px rgba(0,0,0,0.1)">
    <h1 style="color:#10b981;margin:0 0 1rem">✓ Authenticated</h1>
    <p style="color:#666">You can close this window and return to OpenCode.</p>
  </div>
</body>
</html>`;

  server = createServer((req, res) => {
    if (!req.url) {
      res.writeHead(400);
      res.end("Bad request");
      return;
    }

    const url = new URL(req.url, `http://localhost:${AUTH_PORT}`);
    if (url.pathname !== "/oauth-callback") {
      res.writeHead(404);
      res.end("Not found");
      return;
    }

    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    const error = url.searchParams.get("error");

    if (error) {
      res.writeHead(400, { "Content-Type": "text/html" });
      res.end(`<!DOCTYPE html><html><body><h1>Error: ${error}</h1></body></html>`);
      rejectCallback(new Error(`OAuth error: ${error}`));
      return;
    }

    if (!code || !state) {
      res.writeHead(400);
      res.end("Missing code or state");
      return;
    }

    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(successResponse);

    setImmediate(() => server.close());
    resolveCallback({ code, state });
  });

  server.on("error", (error) => {
    rejectCallback(error instanceof Error ? error : new Error(String(error)));
  });

  server.listen(AUTH_PORT, "127.0.0.1", () => {
    console.log(`OAuth server listening on port ${AUTH_PORT}`);
  });

  return {
    waitForCallback: () => callbackPromise,
    close: () => {
      if (!settled) {
        rejectCallback(new Error("OAuth listener closed"));
      }
      server.close(() => {});
    },
  };
}

export function createAntigravityPlugin(providerId: string) {
  return async (ctx: PluginContext): Promise<PluginResult> => {
    let getAuth: GetAuth | null = null;
    const client = ctx.client;

    function agyLog(level: "debug" | "info" | "warn" | "error", message: string, extra?: Record<string, unknown>) {
      try {
        (client as any)?.app?.log?.({
          body: { service: "agy", level, message, extra },
        });
      } catch {}
    }

    const quoteTool = tool({
      description: "Show Antigravity API quota usage",
      args: {},
      async execute() {
        if (!getAuth) return "Not authenticated";
        const auth = await getAuth();
        if (!isOAuthAuth(auth)) return "Not authenticated with OAuth";

        const refreshParts = auth.refresh?.split("|") || [];
        const refreshToken = refreshParts[0];
        const projectId = refreshParts[1] || DEFAULT_PROJECT_ID;

        if (!refreshToken) return "No refresh token";

        let accessToken = auth.access || "";
        if (!accessToken || (auth.expires && auth.expires <= Date.now() + 60_000)) {
          const body = new URLSearchParams({
            grant_type: "refresh_token",
            refresh_token: refreshToken,
            client_id: GOOGLE_CLIENT_ID,
            client_secret: GOOGLE_CLIENT_SECRET,
          });
          const res = await fetch("https://oauth2.googleapis.com/token", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body,
          });
          if (!res.ok) return "Failed to refresh token";
          const data: any = await res.json();
          accessToken = data.access_token;
        }

        const r = await fetch(`${ANTIGRAVITY_BASE}/v1internal:retrieveUserQuotaSummary`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
            "User-Agent": ANTIGRAVITY_HEADERS["User-Agent"],
          },
          body: JSON.stringify({ project: projectId }),
        });
        if (!r.ok) return "Failed to fetch quota";
        const quota: any = await r.json();
        if (!quota.buckets || quota.buckets.length === 0) return "No quota data";

        return quota.buckets.map((b: any) =>
          `• ${b.displayName} (${b.window}): ${Math.round(b.remainingFraction * 100)}% remaining — resets ${b.resetTime}`
        ).join("\n");
      },
    });

    return {
      auth: {
        provider: providerId,
        loader: async (authGetter: GetAuth, provider: Provider): Promise<LoaderResult | Record<string, unknown>> => {
          getAuth = authGetter;
          agyLog("info", "Loader initialized");

          if (provider.models) {
            for (const model of Object.values(provider.models)) {
              if (model) model.cost = { input: 0, output: 0 };
            }
          }

          return {
            apiKey: "",
            async fetch(input: RequestInfo, init?: RequestInit): Promise<Response> {
              if (!isGenerativeLanguageRequest(input)) {
                return fetch(input, init);
              }

              agyLog("info", "Refreshing token...");

              const auth = await authGetter();
              if (!isOAuthAuth(auth)) {
                agyLog("warn", "Not authenticated");
                return new Response(JSON.stringify({ error: { message: "Not authenticated" } }), {
                  status: 401,
                  headers: { "Content-Type": "application/json" },
                });
              }

              const refreshParts = auth.refresh?.split("|") || [];
              const refreshToken = refreshParts[0];
              let projectId = refreshParts[1] || DEFAULT_PROJECT_ID;

              let accessToken = auth.access || "";
              if (!accessToken || (auth.expires && auth.expires <= Date.now() + 60_000)) {
                if (!refreshToken) {
                  agyLog("error", "No refresh token available");
                  return new Response(JSON.stringify({ error: { message: "No refresh token" } }), {
                    status: 401,
                    headers: { "Content-Type": "application/json" },
                  });
                }
                agyLog("info", "Token expired, refreshing...");
                const body = new URLSearchParams({
                  grant_type: "refresh_token",
                  refresh_token: refreshToken,
                  client_id: GOOGLE_CLIENT_ID,
                  client_secret: GOOGLE_CLIENT_SECRET,
                });
                const res = await fetch("https://oauth2.googleapis.com/token", {
                  method: "POST",
                  headers: { "Content-Type": "application/x-www-form-urlencoded" },
                  body,
                });
                if (!res.ok) {
                  agyLog("error", "Token refresh failed");
                  return new Response(JSON.stringify({ error: { message: "Token refresh failed" } }), {
                    status: 401,
                    headers: { "Content-Type": "application/json" },
                  });
                }
                const data: any = await res.json();
                accessToken = data.access_token;
                agyLog("info", "Token refreshed");
              } else {
                agyLog("debug", "Token valid");
              }

              const urlString = toUrlString(input);
              let model = "gemini-3-flash";
              try {
                const urlObj = new URL(urlString);
                const pathParts = urlObj.pathname.split("/");
                model = pathParts[pathParts.length - 1] || "gemini-3-flash";
              } catch {
                model = urlString;
              }

              let bodyText = "";
              if (init?.body && typeof init.body === "string") {
                bodyText = init.body;
              } else if (init?.body && init.body instanceof Uint8Array) {
                bodyText = new TextDecoder().decode(init.body);
              } else if (init?.body && typeof (init.body as any).text === "function") {
                bodyText = await (init.body as any).text().catch(() => "");
              } else if (input instanceof Request) {
                bodyText = await input.clone().text().catch(() => "");
              }

              let parsed: any;
              try { parsed = JSON.parse(bodyText); } catch { parsed = null; }
              if (parsed?.model) model = parsed.model;
              const isStream = parsed?.stream === true;

              const resolvedModel = resolveModelId(model);
              agyLog("debug", `Request: ${resolvedModel} (stream: ${isStream})`);

              const agyBody: AntigravityRequestBody = {
                project: projectId,
                model: resolvedModel,
                request: parseGeminiRequest(parsed || {}),
                userAgent: "antigravity/1.19.4",
                requestId: crypto.randomUUID(),
              };

              const agRes = await fetch(`${ANTIGRAVITY_BASE}/v1internal:generateContent`, {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  Authorization: `Bearer ${accessToken}`,
                  ...ANTIGRAVITY_HEADERS,
                },
                body: JSON.stringify(agyBody),
              });

              if (!agRes.ok) {
                const errText = await agRes.text();
                agyLog("error", `API error ${agRes.status}`, { message: errText.substring(0, 200) });
                const errJson = (() => { try { return JSON.parse(errText); } catch { return {}; } })();
                return new Response(JSON.stringify({ error: { message: errJson.error?.message || errText } }), {
                  status: agRes.status,
                  headers: { "Content-Type": "application/json" },
                });
              }

              const agData: AntigravityResponse = await agRes.json();
              const openAIResponse = toOpenAIResponse(agData, resolvedModel);
              const contentLen = openAIResponse.choices?.[0]?.message?.content?.length ?? 0;
              agyLog("debug", `Response: ${contentLen} chars`);

              // If client expects streaming, return SSE format
              if (isStream) {
                const sseLines = [
                  `data: ${JSON.stringify({
                    id: openAIResponse.id,
                    object: "chat.completion.chunk",
                    created: openAIResponse.created,
                    model: openAIResponse.model,
                    choices: [{
                      index: 0,
                      delta: { role: "assistant", content: openAIResponse.choices?.[0]?.message?.content || "" },
                      finish_reason: openAIResponse.choices?.[0]?.finish_reason || "stop",
                    }],
                  })}`,
                  "",
                  "data: [DONE]",
                  "",
                ].join("\n");
                return new Response(sseLines, {
                  status: 200,
                  headers: {
                    "Content-Type": "text/event-stream",
                    "Cache-Control": "no-cache",
                    Connection: "keep-alive",
                  },
                });
              }

              return Response.json(openAIResponse);
            },
          } as LoaderResult;
        },
        methods: [
          {
            label: "Antigravity (Google OAuth)",
            type: "oauth" as const,
            authorize: async (inputs?: Record<string, string>): Promise<OAuthAuthorizationResult> => {
              const pkce = await generatePKCE();
              const state = encodeState({ verifier: pkce.verifier, projectId: "" });
              const url = buildAuthorizationUrl(pkce, state);

              // CLI mode with code provided - just exchange it
              if (inputs?.code) {
                return exchangeCode(inputs.code, pkce.verifier) as any;
              }

              // CLI mode without code - start server, open browser, wait for callback
              const server = startOAuthServer();
              openBrowser(url);
              console.log("\nWaiting for Google authentication...\n");

              try {
                const result = await server.waitForCallback();
                return exchangeCode(result.code, result.state) as any;
              } catch (error: any) {
                return { type: "failed", error: error.message } as any;
              }
            },
          } as AuthMethod,
        ],
      },
      tool: {
        quote: quoteTool,
      },
    };
  };
}

export default createAntigravityPlugin;
