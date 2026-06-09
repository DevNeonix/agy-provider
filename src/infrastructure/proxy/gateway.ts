import * as crypto from "node:crypto";
import * as https from "node:https";
import * as http from "node:http";
import { ENDPOINTS } from "../../domain/constants.js";
import { getAgyHeaders } from "./agyHeaders.js";
import { stripThoughtSignature } from "./transformer.js";
import { state } from "../../application/runtimeState.js";

/**
 * Status codes that warrant retrying on the next endpoint (mirrors gemini-cli).
 * All other 4xx are client errors — forward immediately without retry.
 */
function isRetryableStatus(code: number): boolean {
  return code === 429 || code === 499 || (code >= 500 && code <= 599);
}

/**
 * Forwards a generate-content request to Antigravity's API, trying each
 * endpoint in fallback order.  Streams or buffers the response back to the
 * caller's ServerResponse.
 */
export async function forwardToAntigravity(
  res: http.ServerResponse,
  modelId: string,
  isStream: boolean,
  bearerToken: string,
  geminiBody: Record<string, unknown>,
): Promise<void> {
  const agyPath = isStream
    ? "/v1internal:streamGenerateContent?alt=sse"
    : "/v1internal:generateContent";

  const agyBodyObj = {
    model:          modelId,
    project:        state.projectId,
    user_prompt_id: crypto.randomUUID(),
    request:        geminiBody,
  };
  const agyBodyStr = JSON.stringify(agyBodyObj);

  const agyHeaders: Record<string, string> = {
    "Content-Type":   "application/json",
    "Content-Length": String(Buffer.byteLength(agyBodyStr)),
    Authorization:    `Bearer ${bearerToken}`,
    ...getAgyHeaders(),
  };

  let lastError = "";

  for (const endpoint of ENDPOINTS) {
    const endpointUrl = new URL(`${endpoint}${agyPath}`);

    const success = await new Promise<boolean>((resolveReq) => {
      const agyReq = https.request(
        {
          hostname: endpointUrl.hostname,
          port:     443,
          path:     endpointUrl.pathname + endpointUrl.search,
          method:   "POST",
          headers:  agyHeaders,
        },
        (agyRes) => {
          if (!agyRes.statusCode) { resolveReq(false); return; }

          if (agyRes.statusCode >= 400) {
            const chunks: Buffer[] = [];
            agyRes.on("data", (c: Buffer) => chunks.push(c));
            agyRes.on("end", () => {
              const body = Buffer.concat(chunks).toString("utf8");
              if (!isRetryableStatus(agyRes.statusCode!)) {
                console.error(`[agy] ${endpoint}: ${agyRes.statusCode} (client error)`);
                if (!res.headersSent) {
                  res.writeHead(agyRes.statusCode!, { "Content-Type": "application/json" });
                  res.end(body);
                }
                resolveReq(true);
              } else {
                lastError = `${endpoint}: ${agyRes.statusCode} ${body.slice(0, 400)}`;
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
              Connection:      "keep-alive",
            });

            let buf = "";
            let sseLines: string[] = [];

            const flushSse = () => {
              if (sseLines.length === 0) return;
              const payload = sseLines.join("\n");
              sseLines = [];
              if (payload === "[DONE]") { res.write("data: [DONE]\n\n"); return; }
              try {
                const parsed  = JSON.parse(payload) as { response?: Record<string, unknown>; [k: string]: unknown };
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
                if (line.startsWith("data: "))      sseLines.push(line.slice(6));
                else if (line.trim() === "")         flushSse();
              }
            });

            agyRes.on("end", () => {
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
                const parsed  = JSON.parse(raw) as { response?: Record<string, unknown>; [k: string]: unknown };
                const content = (parsed["response"] ?? parsed) as Record<string, unknown>;
                stripThoughtSignature(content);
                const body = JSON.stringify(content);
                res.writeHead(agyRes.statusCode!, {
                  "Content-Type":   "application/json",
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

