import * as crypto from "node:crypto";
import * as https from "node:https";
import { ENDPOINTS } from "../../domain/constants.js";
import { KNOWN_CAPABILITIES, generateCandidateIds, inferCapabilities } from "../../domain/models.js";
import { getAgyHeaders } from "../proxy/agyHeaders.js";
import { state } from "../../application/runtimeState.js";

export interface ResolvedModel {
  id:   string;
  name: string;
  ctx:  number;
  out:  number;
  r:    boolean;
}

/**
 * Live-discovered models.  null = probe hasn't run yet → callers fall back to
 * the capabilities registry so the proxy is immediately usable.
 */
let liveModels: ResolvedModel[] | null = null;

/** Returns discovered models, or the known-capabilities list before the probe finishes. */
export function getAvailableModels(): ResolvedModel[] {
  if (liveModels !== null) return liveModels;
  // Probe hasn't finished — return known models as immediate fallback
  return Object.entries(KNOWN_CAPABILITIES).map(([id, c]) => ({ id, ...c }));
}

/** Kicks off background discovery 2 s after the proxy starts. */
export function probeModelsInBackground(): void {
  setTimeout(() => runProbe().catch(() => {}), 2_000);
}

// ─── Internal ─────────────────────────────────────────────────────────────────

async function probeOneModel(modelId: string, token: string): Promise<boolean> {
  const body = JSON.stringify({
    model:          modelId,
    project:        state.projectId,
    user_prompt_id: crypto.randomUUID(),
    request: {
      contents:         [{ role: "user", parts: [{ text: "hi" }] }],
      generationConfig: { maxOutputTokens: 1 },
    },
  });

  const headers: Record<string, string> = {
    "Content-Type":   "application/json",
    "Content-Length": String(Buffer.byteLength(body)),
    Authorization:    `Bearer ${token}`,
    ...getAgyHeaders(),
  };

  for (const endpoint of ENDPOINTS) {
    const url = new URL(`${endpoint}/v1internal:generateContent`);

    const status = await new Promise<number>((resolve) => {
      const req = https.request(
        {
          hostname: url.hostname,
          port:     443,
          path:     url.pathname,
          method:   "POST",
          headers,
        },
        (res) => { res.resume(); resolve(res.statusCode ?? 0); },
      );
      req.on("error", () => resolve(0));
      req.setTimeout(8_000, () => { req.destroy(); resolve(0); });
      req.write(body);
      req.end();
    });

    // 404 / 400 → model doesn't exist on this endpoint, try next
    if (status === 404 || status === 400) continue;
    // Any other non-zero response → model is reachable (auth/quota may vary)
    if (status >= 200) return true;
  }
  return false;
}

async function runProbe(): Promise<void> {
  const token = state.accessToken;
  if (!token) return;   // No token — keep fallback list

  const candidates = generateCandidateIds();

  // Probe ALL candidates in parallel (each is a tiny 1-token request, ~8 s timeout)
  const results = await Promise.allSettled(
    candidates.map(async (id) => ({ id, ok: await probeOneModel(id, token) })),
  );

  const working: ResolvedModel[] = [];
  for (const r of results) {
    if (r.status !== "fulfilled" || !r.value.ok) continue;
    const id  = r.value.id;
    const cap = KNOWN_CAPABILITIES[id] ?? inferCapabilities(id);
    working.push({ id, ...cap });
  }

  if (working.length > 0) {
    // Sort: known models first (preserving registry order), then unknowns alphabetically
    const knownOrder = Object.keys(KNOWN_CAPABILITIES);
    working.sort((a, b) => {
      const ai = knownOrder.indexOf(a.id);
      const bi = knownOrder.indexOf(b.id);
      if (ai !== -1 && bi !== -1) return ai - bi;
      if (ai !== -1) return -1;
      if (bi !== -1) return 1;
      return a.id.localeCompare(b.id);
    });
    liveModels = working;
  }
}
