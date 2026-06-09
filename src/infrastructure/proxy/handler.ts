import * as http from "node:http";
import { STATIC_MODELS } from "../../domain/models.js";
import type { StaticModel } from "../../domain/models.js";
import { getAvailableModels } from "../api/modelProbe.js";
import type { ResolvedModel } from "../api/modelProbe.js";
import { sanitizeSchema } from "./transformer.js";
import { forwardToAntigravity } from "./gateway.js";
import { state } from "../../application/runtimeState.js";

// ─── Model listing helpers ────────────────────────────────────────────────────

function toGeminiModelEntry(m: ResolvedModel) {
  return {
    name:                        `models/${m.id}`,
    version:                     m.id,
    displayName:                 m.name,
    description:                 m.name,
    inputTokenLimit:             m.ctx,
    outputTokenLimit:            m.out,
    supportedGenerationMethods:  ["generateContent", "streamGenerateContent"],
    temperature:                 1,
    topP:                        0.95,
    topK:                        64,
  };
}

// ─── Request handler ──────────────────────────────────────────────────────────

/**
 * Routes incoming proxy requests:
 *  - GET  /v1beta/models        → model list
 *  - GET  /v1beta/models/:id    → single model
 *  - POST /v1beta/models/:id:*  → generate / stream
 */
export async function handleProxyRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
): Promise<void> {
  const parsedUrl = new URL(req.url ?? "/", "http://localhost");
  const pathname  = parsedUrl.pathname;

  // ── GET /v1beta/models ───────────────────────────────────────────────────
  if (req.method === "GET" && /^(?:\/v1beta)?\/models\/?$/.test(pathname)) {
    const body = JSON.stringify({ models: getAvailableModels().map(toGeminiModelEntry) });
    res.writeHead(200, {
      "Content-Type":   "application/json",
      "Content-Length": String(Buffer.byteLength(body)),
    });
    res.end(body);
    return;
  }

  // ── GET /v1beta/models/:id ───────────────────────────────────────────────
  const singleMatch = pathname.match(/^(?:\/v1beta)?\/models\/([^/:]+)\/?$/);
  if (req.method === "GET" && singleMatch) {
    const id    = decodeURIComponent(singleMatch[1]!);
    const found = getAvailableModels().find((m) => m.id === id) ??
                  (STATIC_MODELS as readonly StaticModel[]).find((m) => m.id === id);
    if (found) {
      const body = JSON.stringify(toGeminiModelEntry(found));
      res.writeHead(200, {
        "Content-Type":   "application/json",
        "Content-Length": String(Buffer.byteLength(body)),
      });
      res.end(body);
    } else {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { code: 404, message: `Model ${id} not found`, status: "NOT_FOUND" } }));
    }
    return;
  }

  // ── POST :model:(stream)GenerateContent ──────────────────────────────────
  const generateMatch = pathname.match(
    /^(?:\/v1beta)?\/models\/([^/:]+):(streamGenerateContent|generateContent)$/,
  );
  if (!generateMatch || req.method !== "POST") {
    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Not found", path: req.url }));
    return;
  }

  const modelId  = decodeURIComponent(generateMatch[1]!);
  const isStream =
    generateMatch[2] === "streamGenerateContent" ||
    parsedUrl.searchParams.get("alt") === "sse";

  const rawBody = await new Promise<string>((resolve, reject) => {
    let buf = "";
    req.on("data", (c: Buffer) => (buf += c.toString("utf8")));
    req.on("end",   () => resolve(buf));
    req.on("error", reject);
  });

  const geminiBody = JSON.parse(rawBody) as Record<string, unknown>;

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

  const incomingAuth = req.headers["authorization"] as string | undefined;
  const bearerToken  = incomingAuth?.startsWith("Bearer ")
    ? incomingAuth.slice(7)
    : state.accessToken;

  if (!bearerToken) {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "No access token available" }));
    return;
  }

  await forwardToAntigravity(res, modelId, isStream, bearerToken, geminiBody);
}

