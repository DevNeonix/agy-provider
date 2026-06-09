// src/plugin/index.ts
import { exec } from "child_process";
import { createServer } from "http";
import { randomBytes } from "crypto";
import { tool } from "@opencode-ai/plugin";

// src/core/domain/constants.ts
var ANTIGRAVITY_BASE = "https://cloudcode-pa.googleapis.com";
var GOOGLE_CLIENT_ID = "1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com";
var GOOGLE_CLIENT_SECRET = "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";
var REDIRECT_URI = "http://localhost:51121/oauth-callback";
var AUTH_PORT = 51121;
var SCOPES = [
  "https://www.googleapis.com/auth/cloud-platform",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
  "https://www.googleapis.com/auth/cclog",
  "https://www.googleapis.com/auth/experimentsandconfigs"
];
var DEFAULT_PROJECT_ID = "rising-fact-p41fc";
var DEPRECATED_MODELS = {
  "gemini-3.1-pro-high": "gemini-pro-agent"
};
var ANTIGRAVITY_HEADERS = {
  "User-Agent": "antigravity/1.19.4 darwin/arm64",
  "X-Goog-Api-Client": "google-cloud-sdk vscode_cloudshelleditor/0.1",
  "Client-Metadata": '{"ideType":"ANTIGRAVITY","platform":"PLATFORM_UNSPECIFIED","pluginType":"GEMINI"}'
};
var GEMINI_CLI_HEADERS = {
  "User-Agent": "google-api-nodejs-client/9.15.1",
  "Client-Metadata": "ideType=IDE_UNSPECIFIED,platform=PLATFORM_UNSPECIFIED,pluginType=GEMINI"
};

// src/plugin/hooks/config.ts
function resolveModelId(modelId) {
  return DEPRECATED_MODELS[modelId] || modelId;
}

// src/plugin/index.ts
function isOAuthAuth(auth) {
  return auth != null && auth.type === "oauth";
}
function isGenerativeLanguageRequest(input) {
  let host = "";
  if (typeof input === "string") {
    try {
      host = new URL(input).hostname;
    } catch {
      host = input;
    }
  } else if (input instanceof URL) {
    host = input.hostname;
  } else if (input instanceof Request) {
    try {
      host = new URL(input.url).hostname;
    } catch {
      host = "unknown";
    }
  }
  return host === "generativelanguage.googleapis.com" || host.includes("generativelanguage");
}
function toUrlString(input) {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}
function openBrowser(url) {
  const platform = process.platform;
  const cmd = platform === "darwin" ? "open" : platform === "win32" ? "rundll32" : "xdg-open";
  const args = platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url];
  exec(cmd + " " + args.map((a) => `"${a}"`).join(" "), { stdio: "ignore" });
}
function base64URLEncode(buffer) {
  return btoa(String.fromCharCode(...new Uint8Array(buffer))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function encodeState(payload) {
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}
async function generatePKCE() {
  const verifier = base64URLEncode(randomBytes(64).buffer);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64URLEncode(hash) };
}
function buildAuthorizationUrl(pkce, state) {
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
async function exchangeCode(code, verifier) {
  const body = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    client_secret: GOOGLE_CLIENT_SECRET,
    code,
    grant_type: "authorization_code",
    redirect_uri: REDIRECT_URI,
    code_verifier: verifier
  });
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body
  });
  if (!res.ok) {
    const err = await res.text();
    return { type: "failed", error: err };
  }
  const data = await res.json();
  if (!data.refresh_token) return { type: "failed", error: "No refresh token" };
  let email;
  try {
    const userRes = await fetch("https://www.googleapis.com/oauth2/v1/userinfo?alt=json", {
      headers: { Authorization: `Bearer ${data.access_token}` }
    });
    if (userRes.ok) {
      const userData = await userRes.json();
      email = userData.email;
    }
  } catch {
  }
  let projectId = "";
  try {
    const loadRes = await fetch(`${ANTIGRAVITY_BASE}/v1internal:loadCodeAssist`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${data.access_token}`,
        "Content-Type": "application/json",
        ...GEMINI_CLI_HEADERS
      },
      body: JSON.stringify({
        metadata: { ideType: "ANTIGRAVITY", platform: "PLATFORM_UNSPECIFIED", pluginType: "GEMINI" }
      })
    });
    if (loadRes.ok) {
      const loadData = await loadRes.json();
      projectId = loadData.cloudaicompanionProject || "";
    }
  } catch {
  }
  return {
    type: "success",
    refresh: `${data.refresh_token}|${projectId}`,
    access: data.access_token,
    expires: Date.now() + data.expires_in * 1e3,
    email,
    projectId
  };
}
function parseGeminiRequest(openAIPayload) {
  const result = {};
  if (!openAIPayload || typeof openAIPayload !== "object") return result;
  if (openAIPayload.contents) {
    result.contents = openAIPayload.contents;
    if (openAIPayload.systemInstruction) result.systemInstruction = openAIPayload.systemInstruction;
    if (openAIPayload.generationConfig) result.generationConfig = openAIPayload.generationConfig;
    return result;
  }
  if (openAIPayload.messages && Array.isArray(openAIPayload.messages)) {
    const contents = [];
    let systemInstruction = null;
    for (const msg of openAIPayload.messages) {
      if (msg.role === "system") {
        systemInstruction = { parts: [{ text: typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content) }] };
        continue;
      }
      const role = msg.role === "assistant" ? "model" : "user";
      let parts = [];
      if (typeof msg.content === "string") {
        parts = [{ text: msg.content }];
      } else if (Array.isArray(msg.content)) {
        parts = msg.content.map((p) => {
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
  if (openAIPayload.temperature || openAIPayload.max_tokens || openAIPayload.top_p) {
    result.generationConfig = {};
    if (openAIPayload.temperature) result.generationConfig.temperature = openAIPayload.temperature;
    if (openAIPayload.max_tokens) result.generationConfig.maxOutputTokens = openAIPayload.max_tokens;
    if (openAIPayload.top_p) result.generationConfig.topP = openAIPayload.top_p;
    if (openAIPayload.stop) result.generationConfig.stopSequences = Array.isArray(openAIPayload.stop) ? openAIPayload.stop : [openAIPayload.stop];
  }
  return result;
}
function toOpenAIResponse(ag, model) {
  const candidates = ag.response?.candidates || ag.candidates;
  const usageMeta = ag.response?.usageMetadata || ag.usageMetadata;
  const text = candidates?.[0]?.content?.parts?.filter((p) => p.text).map((p) => p.text).join("") || "";
  const finishReason = mapFinishReason(candidates?.[0]?.finishReason);
  return {
    id: `chatcmpl-agy-${Date.now()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1e3),
    model,
    choices: [{
      index: 0,
      message: { role: "assistant", content: text },
      finish_reason: finishReason
    }],
    usage: {
      prompt_tokens: usageMeta?.promptTokenCount || 0,
      completion_tokens: usageMeta?.candidatesTokenCount || 0,
      total_tokens: usageMeta?.totalTokenCount || 0
    }
  };
}
function mapFinishReason(reason) {
  switch (reason) {
    case "STOP":
      return "stop";
    case "MAX_TOKENS":
      return "length";
    case "SAFETY":
      return "content_filter";
    default:
      return "stop";
  }
}
function startOAuthServer(timeoutMs = 5 * 60 * 1e3) {
  let settled = false;
  let resolveCallback;
  let rejectCallback;
  let timeoutHandle;
  let server2;
  const callbackPromise = new Promise((resolve, reject) => {
    resolveCallback = (result) => {
      if (settled) return;
      settled = true;
      if (timeoutHandle) clearTimeout(timeoutHandle);
      resolve(result);
    };
    rejectCallback = (error) => {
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
    <h1 style="color:#10b981;margin:0 0 1rem">\u2713 Authenticated</h1>
    <p style="color:#666">You can close this window and return to OpenCode.</p>
  </div>
</body>
</html>`;
  server2 = createServer((req, res) => {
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
    setImmediate(() => server2.close());
    resolveCallback({ code, state });
  });
  server2.on("error", (error) => {
    rejectCallback(error instanceof Error ? error : new Error(String(error)));
  });
  server2.listen(AUTH_PORT, "127.0.0.1", () => {
    console.log(`OAuth server listening on port ${AUTH_PORT}`);
  });
  return {
    waitForCallback: () => callbackPromise,
    close: () => {
      if (!settled) {
        rejectCallback(new Error("OAuth listener closed"));
      }
      server2.close(() => {
      });
    }
  };
}
function createAntigravityPlugin(providerId) {
  return async (ctx) => {
    let getAuth = null;
    const client = ctx.client;
    function agyLog(level, message, extra) {
      try {
        client?.app?.log?.({
          body: { service: "agy", level, message, extra }
        });
      } catch {
      }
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
        if (!accessToken || auth.expires && auth.expires <= Date.now() + 6e4) {
          const body = new URLSearchParams({
            grant_type: "refresh_token",
            refresh_token: refreshToken,
            client_id: GOOGLE_CLIENT_ID,
            client_secret: GOOGLE_CLIENT_SECRET
          });
          const res = await fetch("https://oauth2.googleapis.com/token", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body
          });
          if (!res.ok) return "Failed to refresh token";
          const data = await res.json();
          accessToken = data.access_token;
        }
        const r = await fetch(`${ANTIGRAVITY_BASE}/v1internal:retrieveUserQuotaSummary`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
            "User-Agent": ANTIGRAVITY_HEADERS["User-Agent"]
          },
          body: JSON.stringify({ project: projectId })
        });
        if (!r.ok) return "Failed to fetch quota";
        const quota = await r.json();
        if (!quota.buckets || quota.buckets.length === 0) return "No quota data";
        return quota.buckets.map(
          (b) => `\u2022 ${b.displayName} (${b.window}): ${Math.round(b.remainingFraction * 100)}% remaining \u2014 resets ${b.resetTime}`
        ).join("\n");
      }
    });
    return {
      auth: {
        provider: providerId,
        loader: async (authGetter, provider) => {
          getAuth = authGetter;
          agyLog("info", "Loader initialized");
          if (provider.models) {
            for (const model of Object.values(provider.models)) {
              if (model) model.cost = { input: 0, output: 0 };
            }
          }
          return {
            apiKey: "",
            async fetch(input, init) {
              if (!isGenerativeLanguageRequest(input)) {
                return fetch(input, init);
              }
              agyLog("info", "Refreshing token...");
              const auth = await authGetter();
              if (!isOAuthAuth(auth)) {
                agyLog("warn", "Not authenticated");
                return new Response(JSON.stringify({ error: { message: "Not authenticated" } }), {
                  status: 401,
                  headers: { "Content-Type": "application/json" }
                });
              }
              const refreshParts = auth.refresh?.split("|") || [];
              const refreshToken = refreshParts[0];
              let projectId = refreshParts[1] || DEFAULT_PROJECT_ID;
              let accessToken = auth.access || "";
              if (!accessToken || auth.expires && auth.expires <= Date.now() + 6e4) {
                if (!refreshToken) {
                  agyLog("error", "No refresh token available");
                  return new Response(JSON.stringify({ error: { message: "No refresh token" } }), {
                    status: 401,
                    headers: { "Content-Type": "application/json" }
                  });
                }
                agyLog("info", "Token expired, refreshing...");
                const body = new URLSearchParams({
                  grant_type: "refresh_token",
                  refresh_token: refreshToken,
                  client_id: GOOGLE_CLIENT_ID,
                  client_secret: GOOGLE_CLIENT_SECRET
                });
                const res = await fetch("https://oauth2.googleapis.com/token", {
                  method: "POST",
                  headers: { "Content-Type": "application/x-www-form-urlencoded" },
                  body
                });
                if (!res.ok) {
                  agyLog("error", "Token refresh failed");
                  return new Response(JSON.stringify({ error: { message: "Token refresh failed" } }), {
                    status: 401,
                    headers: { "Content-Type": "application/json" }
                  });
                }
                const data = await res.json();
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
              } else if (init?.body && typeof init.body.text === "function") {
                bodyText = await init.body.text().catch(() => "");
              } else if (input instanceof Request) {
                bodyText = await input.clone().text().catch(() => "");
              }
              let parsed;
              try {
                parsed = JSON.parse(bodyText);
              } catch {
                parsed = null;
              }
              if (parsed?.model) model = parsed.model;
              const isStream = parsed?.stream === true;
              const resolvedModel = resolveModelId(model);
              agyLog("debug", `Request: ${resolvedModel} (stream: ${isStream})`);
              const agyBody = {
                project: projectId,
                model: resolvedModel,
                request: parseGeminiRequest(parsed || {}),
                userAgent: "antigravity/1.19.4",
                requestId: crypto.randomUUID()
              };
              const agRes = await fetch(`${ANTIGRAVITY_BASE}/v1internal:generateContent`, {
                method: "POST",
                headers: {
                  "Content-Type": "application/json",
                  Authorization: `Bearer ${accessToken}`,
                  ...ANTIGRAVITY_HEADERS
                },
                body: JSON.stringify(agyBody)
              });
              if (!agRes.ok) {
                const errText = await agRes.text();
                agyLog("error", `API error ${agRes.status}`, { message: errText.substring(0, 200) });
                const errJson = (() => {
                  try {
                    return JSON.parse(errText);
                  } catch {
                    return {};
                  }
                })();
                return new Response(JSON.stringify({ error: { message: errJson.error?.message || errText } }), {
                  status: agRes.status,
                  headers: { "Content-Type": "application/json" }
                });
              }
              const agData = await agRes.json();
              const openAIResponse = toOpenAIResponse(agData, resolvedModel);
              const contentLen = openAIResponse.choices?.[0]?.message?.content?.length ?? 0;
              agyLog("debug", `Response: ${contentLen} chars`);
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
                      finish_reason: openAIResponse.choices?.[0]?.finish_reason || "stop"
                    }]
                  })}`,
                  "",
                  "data: [DONE]",
                  ""
                ].join("\n");
                return new Response(sseLines, {
                  status: 200,
                  headers: {
                    "Content-Type": "text/event-stream",
                    "Cache-Control": "no-cache",
                    Connection: "keep-alive"
                  }
                });
              }
              return Response.json(openAIResponse);
            }
          };
        },
        methods: [
          {
            label: "Antigravity (Google OAuth)",
            type: "oauth",
            authorize: async (inputs) => {
              const pkce = await generatePKCE();
              const state = encodeState({ verifier: pkce.verifier, projectId: "" });
              const url = buildAuthorizationUrl(pkce, state);
              if (inputs?.code) {
                return exchangeCode(inputs.code, pkce.verifier);
              }
              const server2 = startOAuthServer();
              openBrowser(url);
              console.log("\nWaiting for Google authentication...\n");
              try {
                const result = await server2.waitForCallback();
                return exchangeCode(result.code, result.state);
              } catch (error) {
                return { type: "failed", error: error.message };
              }
            }
          }
        ]
      },
      tool: {
        quote: quoteTool
      }
    };
  };
}

// index.ts
var server = createAntigravityPlugin("agy");
var index_default = server;
export {
  index_default as default,
  server
};
//# sourceMappingURL=index.js.map