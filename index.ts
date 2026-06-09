/**
 * agy-provider — Antigravity OpenCode Plugin
 *
 * Based on:
 * - Binary analysis of Antigravity 2.0.11
 * - https://github.com/NoeFabris/opencode-antigravity-auth
 *
 * Architecture:
 *   OpenCode → @ai-sdk/google → Local Proxy → Antigravity API
 *
 * The local proxy translates @ai-sdk/google's Gemini API requests into
 * Antigravity's cloudcode-pa format and unwraps SSE responses.
 */

import type { Plugin, PluginModule } from "@opencode-ai/plugin";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import * as os from "node:os";
import * as path from "node:path";

// ─── Constants ────────────────────────────────────────────────────────────────

/** OpenCode provider ID — must match the key used in opencode.json + auth.json */
const PROVIDER_ID = "agy";

/** OAuth app credentials from Antigravity CLI binary */
const CLIENT_ID =
  "1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com";
const CLIENT_SECRET = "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";

/**
 * Fixed OAuth callback port matching the reference implementation.
 * Google OAuth only allows pre-registered redirect URIs.
 */
const OAUTH_PORT = 51121;
const OAUTH_REDIRECT_URI = `http://localhost:${OAUTH_PORT}/oauth-callback`;

/**
 * Antigravity API endpoints (fallback order: daily → autopush → prod).
 * Mirrors the CLIProxy/Vibeproxy fallback chain.
 */
const ENDPOINTS = [
  "https://daily-cloudcode-pa.sandbox.googleapis.com",
  "https://autopush-cloudcode-pa.sandbox.googleapis.com",
  "https://cloudcode-pa.googleapis.com",
] as const;

/** Antigravity CLI version embedded in User-Agent */
const AGY_VERSION = "2.0.11";

/** OAuth scopes required by Antigravity */
const OAUTH_SCOPES = [
  "https://www.googleapis.com/auth/cloud-platform",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
  "https://www.googleapis.com/auth/cclog",
  "https://www.googleapis.com/auth/experimentsandconfigs",
];

/** Default fallback project ID */
const DEFAULT_PROJECT_ID = "rising-fact-p41fc";

// ─── Request headers matching Antigravity IDE plugin ─────────────────────────

function getAgyHeaders(): Record<string, string> {
  return {
    "User-Agent": `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Antigravity/${AGY_VERSION} Chrome/146.0.7680.72 Electron/41.0.2 Safari/537.36`,
    "X-Goog-Api-Client": "google-cloud-sdk vscode_cloudshelleditor/0.1",
    "Client-Metadata": JSON.stringify({
      ideType: "ANTIGRAVITY",
      platform: process.platform === "win32" ? "WINDOWS" : "MACOS",
      pluginType: "GEMINI",
    }),
  };
}

// ─── Token parsing helpers ────────────────────────────────────────────────────

/**
 * The refresh token is stored as "{googleRefreshToken}|{projectId}".
 */
function parseRefreshToken(raw: string): { refreshToken: string; projectId: string } {
  const pipeIdx = raw.indexOf("|");
  if (pipeIdx === -1) return { refreshToken: raw, projectId: "" };
  return {
    refreshToken: raw.slice(0, pipeIdx),
    projectId: raw.slice(pipeIdx + 1),
  };
}

function formatRefreshToken(refreshToken: string, projectId: string): string {
  return projectId ? `${refreshToken}|${projectId}` : refreshToken;
}

// ─── Shared runtime state ─────────────────────────────────────────────────────

interface RuntimeState {
  accessToken: string | null;
  projectId: string;
  refreshToken: string | null;
}

const state: RuntimeState = {
  accessToken: null,
  projectId: DEFAULT_PROJECT_ID,
  refreshToken: null,
};

/**
 * Bootstrap state from auth.json at module load time.
 */
function bootFromDisk(): void {
  try {
    const authPath = path.join(
      os.homedir(),
      ".local",
      "share",
      "opencode",
      "auth.json",
    );
    const raw = JSON.parse(fs.readFileSync(authPath, "utf8")) as Record<
      string,
      { type?: string; access?: string; refresh?: string; expires?: number }
    >;
    const entry = raw[PROVIDER_ID];
    if (!entry || entry.type !== "oauth") return;

    if (entry.access) state.accessToken = entry.access;
    if (entry.refresh) state.refreshToken = entry.refresh;
    state.projectId = DEFAULT_PROJECT_ID;

    // Auto-refresh if expired or expiring in the next 5 minutes
    const expiresIn = (entry.expires ?? 0) - Date.now();
    if (expiresIn < 5 * 60_000 && entry.refresh) {
      console.error("[agy] Boot: token expired or expiring soon — refreshing...");
      doRefresh(entry.refresh)
        .then((t) => {
          if (!t) { console.error("[agy] Boot refresh failed"); return; }
          state.accessToken = t.access_token;
          // Persist refreshed token back to auth.json
          try {
            const updated = JSON.parse(fs.readFileSync(authPath, "utf8")) as Record<string, unknown>;
            updated[PROVIDER_ID] = {
              ...(updated[PROVIDER_ID] as Record<string, unknown>),
              access: t.access_token,
              expires: Date.now() + t.expires_in * 1000,
            };
            fs.writeFileSync(authPath, JSON.stringify(updated, null, 2));
            console.error("[agy] Boot refresh OK — auth.json updated");
          } catch { console.error("[agy] Boot refresh OK (could not persist)"); }
        })
        .catch((e) => console.error("[agy] Boot refresh error:", e));
    }
  } catch {
    /* auth.json not found or unparseable — OK on first run */
  }
}

// ─── Google OAuth helpers ─────────────────────────────────────────────────────

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
}

async function doRefresh(rawRefreshToken: string): Promise<TokenResponse | null> {
  const { refreshToken } = parseRefreshToken(rawRefreshToken);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        refresh_token: refreshToken,
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        grant_type: "refresh_token",
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      console.error(`[agy] refresh failed: ${res.status}`);
      return null;
    }
    return (await res.json()) as TokenResponse;
  } finally {
    clearTimeout(timer);
  }
}

/** Try to get the user's Cloud AI Companion project ID from loadCodeAssist */
async function fetchProjectId(accessToken: string): Promise<string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
    ...getAgyHeaders(),
  };
  const body = JSON.stringify({
    metadata: {
      ideType: "ANTIGRAVITY",
      platform: process.platform === "win32" ? "WINDOWS" : "MACOS",
      pluginType: "GEMINI",
    },
  });

  for (const endpoint of ENDPOINTS) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8_000);
      const res = await fetch(`${endpoint}/v1internal:loadCodeAssist`, {
        method: "POST",
        headers,
        body,
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));

      if (!res.ok) continue;
      const data = (await res.json()) as {
        cloudaicompanionProject?: string | { id?: string };
      };
      const proj = data.cloudaicompanionProject;
      if (typeof proj === "string" && proj) return proj;
      if (proj && typeof proj === "object" && typeof proj.id === "string") return proj.id;
    } catch {
      /* try next endpoint */
    }
  }
  return DEFAULT_PROJECT_ID;
}

// ─── Local proxy server ───────────────────────────────────────────────────────

async function startProxy(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        await handleProxy(req, res);
      } catch (err) {
        if (!res.headersSent) {
          res.writeHead(500, { "Content-Type": "application/json" });
        }
        res.end(JSON.stringify({ error: String(err) }));
      }
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      resolve(port);
    });
  });
}

/**
 * Strip Antigravity-specific `thoughtSignature` blobs from response parts,
 * BUT only from thought/text parts — NOT from functionCall parts.
 *
 * Why: Antigravity attaches thoughtSignature to functionCall parts to link them
 * to the preceding thinking chunk. If we strip it there, the next request that
 * replays the conversation history will be rejected with:
 *   "Function call is missing a thought_signature in functionCall parts."
 *
 * We still remove it from thought/text parts because @ai-sdk/google doesn't
 * understand the opaque compressed bytes and ignoring them is safe there.
 */
function stripThoughtSignature(obj: Record<string, unknown>): void {
  const candidates = obj["candidates"] as Array<{
    content?: { parts?: Array<Record<string, unknown>> };
  }> | undefined;
  if (!Array.isArray(candidates)) return;
  for (const cand of candidates) {
    const parts = cand.content?.parts;
    if (!Array.isArray(parts)) continue;
    for (const part of parts) {
      // Keep thoughtSignature on functionCall parts — the API requires it in
      // subsequent turns to correctly attribute which thought drove the call.
      if ("functionCall" in part) continue;
      delete part["thoughtSignature"];
    }
  }
}

/**
 * Recursively sanitize JSON Schema objects in function declarations for the
 * Antigravity API (Gemini v1internal proto).
 *
 * Issues fixed:
 * 1. `anyOf`/`oneOf` with null variant → `{ ...schema, nullable: true }`.
 *    The Gemini proto uses `nullable: true` — not JSON Schema union types.
 *    "Starting an object on a scalar field" errors come from unsupported anyOf.
 * 2. Boolean/number enum values → coerced to strings (TYPE_STRING violation).
 * 3. JSON Schema meta-schemas `true`/`false` → replaced with `{}`/`{not:{}}`.
 * 4. Unsupported keywords (`allOf`, `$ref`, `if/then/else`, etc.) → removed.
 */
function sanitizeSchema(val: unknown): unknown {
  // JSON Schema meta-schemas: true = accept-all, false = reject-all
  if (val === true) return {};
  if (val === false) return { not: {} };
  if (val === null || typeof val !== "object") return val;
  if (Array.isArray(val)) return val.map(sanitizeSchema);

  let obj = val as Record<string, unknown>;

  // ── Normalize anyOf/oneOf ────────────────────────────────────────────────
  // Gemini proto Schema has no anyOf/oneOf field. Convert the common pattern
  // [schema, { type: "null" }] → { ...schema, nullable: true }.
  for (const unionKey of ["anyOf", "oneOf"] as const) {
    const variants = obj[unionKey];
    if (!Array.isArray(variants) || variants.length === 0) continue;

    const isNullSchema = (v: unknown) =>
      v !== null &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      (v as Record<string, unknown>)["type"] === "null";

    const nonNull = variants.filter(v => !isNullSchema(v));
    const hasNull  = nonNull.length < variants.length;

    const merged: Record<string, unknown> = { ...obj };
    delete merged[unionKey];
    if (hasNull) merged["nullable"] = true;

    if (nonNull.length === 1) {
      // Merge single non-null variant into the parent object
      obj = { ...merged, ...(nonNull[0] as Record<string, unknown>) };
    } else if (nonNull.length === 0) {
      obj = { nullable: true };
    } else {
      // Multiple non-null variants: keep them but annotate nullable
      if (hasNull) merged[unionKey] = nonNull;
      obj = merged;
    }
    break; // Only process the first union keyword found
  }

  // ── Build sanitized output ───────────────────────────────────────────────
  // Skip keywords that Antigravity's Gemini proto doesn't recognise.
  // "nullable" causes "Starting an object on a scalar field" errors because
  // the v1internal proto Schema does NOT include a nullable field — the API
  // uses the `required` array to distinguish optional vs required params.
  const SKIP = new Set([
    "nullable",  // ← v1internal proto rejects this on property schemas
    "allOf", "not", "if", "then", "else", "$ref", "$schema", "$id", "definitions", "$defs",
  ]);

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (SKIP.has(k)) continue;

    if (k === "enum" && Array.isArray(v)) {
      // Coerce all non-string/non-null enum values to strings.
      out[k] = v.map(item =>
        item !== null && typeof item !== "string" ? String(item) : item,
      );
      continue;
    }
    out[k] = sanitizeSchema(v);
  }
  return out;
}

/**
 * Status codes that warrant retrying on the next endpoint (mirrors gemini-cli).
 * All other 4xx are client errors — forward immediately without retry.
 */
function isRetryableStatus(code: number): boolean {
  return code === 429 || code === 499 || (code >= 500 && code <= 599);
}

/** Build a Gemini-API-compatible model object for the /v1beta/models list */
function toGeminiModelEntry(m: typeof STATIC_MODELS[number]) {
  return {
    name: `models/${m.id}`,
    version: m.id,
    displayName: m.name,
    description: m.name,
    inputTokenLimit: m.ctx,
    outputTokenLimit: m.out,
    supportedGenerationMethods: ["generateContent", "streamGenerateContent"],
    temperature: 1,
    topP: 0.95,
    topK: 64,
  };
}

async function handleProxy(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<void> {
  const parsedUrl = new URL(req.url ?? "/", "http://localhost");
  const pathname  = parsedUrl.pathname;

  // ── GET /v1beta/models  (model listing — required by @ai-sdk/google) ────────
  if (
    req.method === "GET" &&
    /^(?:\/v1beta)?\/models\/?$/.test(pathname)
  ) {
    const models = STATIC_MODELS.map(toGeminiModelEntry);
    const body   = JSON.stringify({ models });
    res.writeHead(200, {
      "Content-Type": "application/json",
      "Content-Length": String(Buffer.byteLength(body)),
    });
    res.end(body);
    return;
  }

  // ── GET /v1beta/models/:id  (single model metadata) ─────────────────────────
  const singleMatch = pathname.match(/^(?:\/v1beta)?\/models\/([^/:]+)\/?$/);
  if (req.method === "GET" && singleMatch) {
    const id    = decodeURIComponent(singleMatch[1]!);
    const found = (STATIC_MODELS as readonly typeof STATIC_MODELS[number][]).find(m => m.id === id);
    if (found) {
      const body = JSON.stringify(toGeminiModelEntry(found));
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Content-Length": String(Buffer.byteLength(body)),
      });
      res.end(body);
    } else {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: 404, message: `Model ${id} not found`, status: "NOT_FOUND" } }));
    }
    return;
  }

  // ── POST generate / stream ───────────────────────────────────────────────────
  const match = pathname.match(
    /^(?:\/v1beta)?\/models\/([^/:]+):(streamGenerateContent|generateContent)$/,
  );

  if (!match || req.method !== "POST") {
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found", path: req.url }));
    return;
  }

  const modelId = decodeURIComponent(match[1]!);
  const isStream =
    match[2] === "streamGenerateContent" ||
    parsedUrl.searchParams.get("alt") === "sse";

  const rawBody = await new Promise<string>((resolve, reject) => {
    let buf = "";
    req.on("data", (c: Buffer) => (buf += c.toString("utf8")));
    req.on("end", () => resolve(buf));
    req.on("error", reject);
  });

  const geminiBody = JSON.parse(rawBody) as Record<string, unknown>;

  // Sanitize tool function declarations: coerce non-string enum values to strings.
  // The Antigravity API rejects boolean/number enum values in STRING-typed fields.
  if (geminiBody["tools"]) {
    geminiBody["tools"] = sanitizeSchema(geminiBody["tools"]) as typeof geminiBody["tools"];
  }

  // Strip generationConfig fields unsupported by Antigravity's v1internal proto.
  // @ai-sdk/google sends thinkingConfig for reasoning models and responseModalities
  // for newer Gemini API versions — both cause INVALID_ARGUMENT (400) upstream.
  if (geminiBody["generationConfig"] && typeof geminiBody["generationConfig"] === "object") {
    const gc = geminiBody["generationConfig"] as Record<string, unknown>;
    delete gc["thinkingConfig"];
    delete gc["responseModalities"];
    delete gc["audioTimestamp"];
    delete gc["speechConfig"];
  }

  // Resolve auth token
  const incomingAuth = req.headers["authorization"] as string | undefined;
  const bearerToken = incomingAuth?.startsWith("Bearer ")
    ? incomingAuth.slice(7)
    : state.accessToken;

  if (!bearerToken) {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "No access token available" }));
    return;
  }

  const agyPath = isStream
    ? "/v1internal:streamGenerateContent?alt=sse"
    : "/v1internal:generateContent";

  // Build the request body matching gemini-cli's CAGenerateContentRequest shape:
  // { model, project, user_prompt_id, request: <Gemini body> }
  const agyBodyObj = {
    model: modelId,
    project: state.projectId,
    user_prompt_id: crypto.randomUUID(),
    request: geminiBody,
  };
  const agyBodyStr = JSON.stringify(agyBodyObj);

  const agyHeaders: Record<string, string> = {
    "Content-Type": "application/json",
    "Content-Length": String(Buffer.byteLength(agyBodyStr)),
    Authorization: `Bearer ${bearerToken}`,
    ...getAgyHeaders(),
  };

  // Do NOT send X-Goog-User-Project — the Antigravity OAuth token already
  // carries billing context. Sending this header causes USER_PROJECT_DENIED
  // because our Google account lacks serviceusage.serviceUsageConsumer on
  // any project we own.

  // Try endpoints in fallback order
  let lastError = "";
  for (const endpoint of ENDPOINTS) {
    const endpointUrl = new URL(`${endpoint}${agyPath}`);
    const success = await new Promise<boolean>((resolveReq) => {
      const agyReq = https.request(
        {
          hostname: endpointUrl.hostname,
          port: 443,
          path: endpointUrl.pathname + endpointUrl.search,
          method: "POST",
          headers: agyHeaders,
        },
        (agyRes) => {
          if (!agyRes.statusCode) { resolveReq(false); return; }

          if (agyRes.statusCode >= 400) {
            const errChunks: Buffer[] = [];
            agyRes.on("data", (c: Buffer) => errChunks.push(c));
            agyRes.on("end", () => {
              const errBody = Buffer.concat(errChunks).toString("utf8");

              if (!isRetryableStatus(agyRes.statusCode!)) {
                // 4xx client error (not 429): the request is invalid — retrying
                // other endpoints won't help. Forward the original error body
                // directly so @ai-sdk/google / OpenCode can surface it properly.
                console.error(`[agy] ${endpoint}: ${agyRes.statusCode} (client error, not retrying)`);
                if (!res.headersSent) {
                  res.writeHead(agyRes.statusCode!, { "Content-Type": "application/json" });
                  res.end(errBody);
                }
                resolveReq(true); // Handled — stop trying other endpoints
              } else {
                // 429 / 499 / 5xx: might work on a different endpoint — retry
                lastError = `${endpoint}: ${agyRes.statusCode} ${errBody.slice(0, 400)}`;
                resolveReq(false);
              }
            });
            agyRes.on("error", () => resolveReq(false));
            return;
          }

          if (isStream) {
            res.writeHead(agyRes.statusCode, {
              "Content-Type": "text/event-stream",
              "Cache-Control": "no-cache",
              Connection: "keep-alive",
            });

            let buf = "";
            // gemini-cli pattern: buffer multiple "data:" lines per SSE event,
            // flush on empty line (RFC 6202). The Antigravity API splits large
            // JSON responses across consecutive "data:" lines.
            let sseLines: string[] = [];

            const flushSse = () => {
              if (sseLines.length === 0) return;
              const payload = sseLines.join("\n");
              sseLines = [];
              if (payload === "[DONE]") { res.write("data: [DONE]\n\n"); return; }
              try {
                const parsed = JSON.parse(payload) as { response?: Record<string, unknown>; [k: string]: unknown };
                const content = (parsed["response"] ?? parsed) as Record<string, unknown>;
                stripThoughtSignature(content);
                res.write(`data: ${JSON.stringify(content)}\n\n`);
              } catch { /* skip malformed chunk */ }
            };

            agyRes.on("data", (chunk: Buffer) => {
              buf += chunk.toString("utf8");
              const lines = buf.split("\n");
              buf = lines.pop() ?? "";

              for (const line of lines) {
                if (line.startsWith("data: ")) {
                  sseLines.push(line.slice(6));
                } else if (line.trim() === "") {
                  // Empty line = end of SSE event
                  flushSse();
                }
                // Ignore: "id:", "event:", comment lines
              }
            });

            agyRes.on("end", () => {
              // Flush any remaining buffered line (no trailing newline in stream)
              if (buf.startsWith("data: ")) sseLines.push(buf.slice(6));
              flushSse();
              res.end();
              resolveReq(true);
            });

            agyRes.on("error", () => { res.end(); resolveReq(false); });
          } else {
            const chunks: Buffer[] = [];
            agyRes.on("data", (c: Buffer) => chunks.push(c));
            agyRes.on("end", () => {
              const raw = Buffer.concat(chunks).toString("utf8");
              try {
                const parsed = JSON.parse(raw) as { response?: Record<string, unknown>; [k: string]: unknown };
                const content = (parsed["response"] ?? parsed) as Record<string, unknown>;
                stripThoughtSignature(content);
                const body = JSON.stringify(content);
                res.writeHead(agyRes.statusCode!, {
                  "Content-Type": "application/json",
                  "Content-Length": String(Buffer.byteLength(body)),
                });
                res.end(body);
              } catch {
                res.writeHead(agyRes.statusCode!, { "Content-Type": "application/json" });
                res.end(raw);
              }
              resolveReq(true);
            });
            agyRes.on("error", () => resolveReq(false));
          }
        },
      );

      agyReq.on("error", (err) => {
        lastError = `${endpoint}: ${err.message}`;
        resolveReq(false);
      });

      agyReq.write(agyBodyStr);
      agyReq.end();
    });

    if (success) return;
  }

  console.error(`[agy] All endpoints failed. Last: ${lastError}`);
  if (!res.headersSent) {
    res.writeHead(502, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Antigravity API unreachable", detail: lastError }));
  }
}

// ─── Static fallback models ───────────────────────────────────────────────────

const STATIC_MODELS = [
  // ── Gemini 3.5 Flash ────────────────────────────────────────────────────────
  { id: "gemini-3.5-flash-low",    name: "Gemini 3.5 Flash (Low)",    ctx: 1_000_000, out: 65_536, r: true  },
  { id: "gemini-3-flash",          name: "Gemini 3.5 Flash (Medium)", ctx: 1_000_000, out: 65_536, r: false },
  { id: "gemini-3.5-flash-high",   name: "Gemini 3.5 Flash (High)",   ctx: 1_000_000, out: 65_536, r: true  },
  // ── Gemini 3.1 Pro ──────────────────────────────────────────────────────────
  { id: "gemini-3.1-pro-low",      name: "Gemini 3.1 Pro (Low)",      ctx: 2_000_000, out: 65_536, r: true  },
  // gemini-3.1-pro-high consistently returns 400 — excluded until it's fixed
  // ── Claude (enterprise quota required — shown with ⚠ in Antigravity app) ───
  { id: "claude-sonnet-4-6",       name: "Claude Sonnet 4.6 (Thinking)", ctx: 200_000, out: 16_384, r: true  },
  { id: "claude-opus-4-6-thinking",name: "Claude Opus 4.6 (Thinking)",   ctx: 200_000, out: 16_384, r: true  },
  // ── GPT-OSS (enterprise quota required) ─────────────────────────────────────
  { id: "gpt-oss-120b-medium",     name: "GPT-OSS 120B (Medium)",     ctx: 128_000,   out: 16_384, r: false },
] as const;

// ─── Plugin ───────────────────────────────────────────────────────────────────

const server: Plugin = async (_input) => {
  bootFromDisk();
  const proxyPort = await startProxy();

  const makeModel = (id: string, name: string, ctx: number, out: number, reasoning: boolean) => ({
    id,
    providerID: PROVIDER_ID,
    name,
    api: { id: "google", url: `http://127.0.0.1:${proxyPort}`, npm: "@ai-sdk/google" },
    capabilities: {
      temperature: true,
      reasoning,
      attachment: true,
      toolcall: true,
      input:  { text: true, audio: false, image: true, video: false, pdf: true },
      output: { text: true, audio: false, image: false, video: false, pdf: false },
      // Gemini thinking models return thought details interleaved in parts.
      // Use "reasoning_details" (not "reasoning_content" which is Claude-specific).
      interleaved: reasoning ? { field: "reasoning_details" as const } : (false as const),
    },
    cost:   { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit:  { context: ctx, output: out },
    status: "active" as const,
    options: {},
    headers: {} as Record<string, string>,
    release_date: "2025-01-01",
  });

  return {
    // Override the agy provider's baseURL to point at our proxy
    config: async (cfg) => {
      if (!cfg.provider) cfg.provider = {};
      const opts = ((cfg.provider[PROVIDER_ID]?.options ?? {}) as Record<string, unknown>);
      opts["baseURL"] = `http://127.0.0.1:${proxyPort}/v1beta`;
      opts["apiKey"]  = "oauth-via-plugin";

      // Build the model map from STATIC_MODELS so the config always reflects
      // the plugin's current list (opencode reads models from config at startup).
      const modelMap: Record<string, { name: string }> = {};
      for (const m of STATIC_MODELS) modelMap[m.id] = { name: m.name };

      if (!cfg.provider[PROVIDER_ID]) {
        cfg.provider[PROVIDER_ID] = {
          name: "Antigravity",
          npm: "@ai-sdk/google",
          options: opts,
          models: modelMap,
        } as unknown as typeof cfg.provider[string];
      } else {
        cfg.provider[PROVIDER_ID].options = opts;
        // Always sync models from STATIC_MODELS — overwrite stale entries
        (cfg.provider[PROVIDER_ID] as unknown as Record<string, unknown>)["models"] = modelMap;
      }
    },

    // Google OAuth 2.0 with PKCE
    auth: {
      provider: PROVIDER_ID,

      loader: async (getAuth) => {
        try {
          const auth = await getAuth();
          if (auth.type === "oauth") {
            state.accessToken  = auth.access;
            state.refreshToken = auth.refresh;
            // Always pin to DEFAULT_PROJECT_ID — ignore any baked-in project ID
            state.projectId = DEFAULT_PROJECT_ID;

            if (auth.expires - Date.now() < 120_000 && auth.refresh) {
              const t = await doRefresh(auth.refresh).catch(() => null);
              if (t) { state.accessToken = t.access_token; }
            }
          }
        } catch { /* ignore */ }
        return {};
      },

      methods: [{
        type: "oauth",
        label: "Sign in with Google (Antigravity)",

        authorize: async () => {
          const verifier  = crypto.randomBytes(32).toString("base64url");
          const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
          const oauthState = crypto.randomBytes(16).toString("hex");

          let resolveCode!: (code: string) => void;
          let rejectCode!:  (e: Error) => void;
          const codePromise = new Promise<string>((res, rej) => {
            resolveCode = res; rejectCode = rej;
          });

          const cbServer = http.createServer((req, res) => {
            try {
              const u = new URL(req.url ?? "/", "http://localhost");
              if (u.pathname !== "/oauth-callback") { res.writeHead(404); res.end(); return; }
              const code = u.searchParams.get("code");
              const err  = u.searchParams.get("error");
              if (err) {
                res.writeHead(400, { "Content-Type": "text/html" });
                res.end(`<h1>Auth failed: ${err}</h1>`);
                rejectCode(new Error(`OAuth error: ${err}`));
                return;
              }
              if (code) {
                res.writeHead(200, { "Content-Type": "text/html" });
                res.end("<h1>Authentication successful! You can close this window.</h1>");
                resolveCode(code);
              }
            } catch (e) {
              res.writeHead(500); res.end();
              rejectCode(e instanceof Error ? e : new Error(String(e)));
            }
          });

          await new Promise<void>((r, e) => {
            cbServer.on("error", e);
            cbServer.listen(OAUTH_PORT, "127.0.0.1", r);
          });

          const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
          authUrl.searchParams.set("client_id",             CLIENT_ID);
          authUrl.searchParams.set("response_type",         "code");
          authUrl.searchParams.set("redirect_uri",          OAUTH_REDIRECT_URI);
          authUrl.searchParams.set("scope",                 OAUTH_SCOPES.join(" "));
          authUrl.searchParams.set("code_challenge",        challenge);
          authUrl.searchParams.set("code_challenge_method", "S256");
          authUrl.searchParams.set("state",                 oauthState);
          authUrl.searchParams.set("access_type",           "offline");
          authUrl.searchParams.set("prompt",                "consent");

          return {
            url: authUrl.toString(),
            instructions:
              "Sign in with the Google account that has Antigravity access. " +
              "Your browser will open automatically.",
            method: "auto" as const,

            callback: async () => {
              try {
                const code = await Promise.race([
                  codePromise,
                  new Promise<never>((_, rej) =>
                    setTimeout(() => rej(new Error("OAuth timeout")), 5 * 60_000),
                  ),
                ]);
                cbServer.close();

                const controller = new AbortController();
                const timer = setTimeout(() => controller.abort(), 15_000);
                const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
                  method: "POST",
                  headers: {
                    "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
                    "Accept": "*/*",
                    "User-Agent": "google-api-nodejs-client/9.15.1",
                  },
                  body: new URLSearchParams({
                    code,
                    client_id:     CLIENT_ID,
                    client_secret: CLIENT_SECRET,
                    redirect_uri:  OAUTH_REDIRECT_URI,
                    grant_type:    "authorization_code",
                    code_verifier: verifier,
                  }),
                  signal: controller.signal,
                }).finally(() => clearTimeout(timer));

                if (!tokenRes.ok) return { type: "failed" as const };
                const tokens = (await tokenRes.json()) as TokenResponse & { refresh_token?: string };
                if (!tokens.refresh_token) return { type: "failed" as const };

                // Always use the known-working Antigravity project ID.
                // fetchProjectId() via loadCodeAssist may return a personal GCP
                // project that lacks the Cloud Code Private API, so we skip it.
                const projectId = DEFAULT_PROJECT_ID;
                const storedRefresh = formatRefreshToken(tokens.refresh_token, projectId);

                state.accessToken  = tokens.access_token;
                state.refreshToken = storedRefresh;
                state.projectId    = projectId;

                return {
                  type:    "success" as const,
                  access:  tokens.access_token,
                  refresh: storedRefresh,
                  expires: Date.now() + tokens.expires_in * 1000,
                };
              } catch (err) {
                console.error("[agy] OAuth callback error:", err);
                cbServer.close();
                return { type: "failed" as const };
              }
            },
          };
        },
      }],
    },

    // Supply models for the agy provider
    provider: {
      id: PROVIDER_ID,

      models: async (_provider, ctx) => {
        if (ctx.auth?.type === "oauth") {
          state.accessToken  = ctx.auth.access;
          state.refreshToken = ctx.auth.refresh;
          // Always pin to DEFAULT_PROJECT_ID — ignore any baked-in project ID
          state.projectId = DEFAULT_PROJECT_ID;

          if (ctx.auth.expires - Date.now() < 5 * 60_000) {
            const t = await doRefresh(ctx.auth.refresh).catch(() => null);
            if (t) state.accessToken = t.access_token;
          }
        }

        const result: Record<string, ReturnType<typeof makeModel>> = {};
        for (const m of STATIC_MODELS) {
          result[m.id] = makeModel(m.id, m.name, m.ctx, m.out, m.r);
        }

        return result;
      },
    },
  };
};

export default { id: PROVIDER_ID, server } satisfies PluginModule;



