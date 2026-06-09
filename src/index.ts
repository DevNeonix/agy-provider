/**
 * agy-provider — Antigravity OpenCode Plugin
 *
 * Based on:
 * - Binary analysis of Antigravity 2.0.11
 * - https://github.com/NoeFabris/opencode-antigravity-auth
 *
 * Architecture:
 *   OpenCode → @ai-sdk/google → Local Proxy → Antigravity API
 */

import type { Plugin, PluginModule } from "@opencode-ai/plugin";
import { PROVIDER_ID, DEFAULT_PROJECT_ID } from "./domain/constants.js";
import { state } from "./application/runtimeState.js";
import { bootFromDisk, refreshIfNeeded } from "./application/authService.js";
import { buildOAuthFlow } from "./infrastructure/auth/oauthFlow.js";
import { startProxy } from "./infrastructure/proxy/server.js";
import { probeModelsInBackground, getAvailableModels } from "./infrastructure/api/modelProbe.js";

// ─── Model factory ────────────────────────────────────────────────────────────

function makeModel(
  proxyPort: number,
  id: string,
  name: string,
  ctx: number,
  out: number,
  reasoning: boolean,
) {
  return {
    id,
    providerID: PROVIDER_ID,
    name,
    api: { id: "google", url: `http://127.0.0.1:${proxyPort}`, npm: "@ai-sdk/google" },
    capabilities: {
      temperature: true,
      reasoning,
      attachment:  true,
      toolcall:    true,
      input:  { text: true, audio: false, image: true, video: false, pdf: true },
      output: { text: true, audio: false, image: false, video: false, pdf: false },
      // Gemini thinking models return thought details interleaved in parts.
      interleaved: reasoning ? { field: "reasoning_details" as const } : (false as const),
    },
    cost:   { input: 0, output: 0, cache: { read: 0, write: 0 } },
    limit:  { context: ctx, output: out },
    status: "active" as const,
    options: {},
    headers: {} as Record<string, string>,
    release_date: "2025-01-01",
  };
}

// ─── Plugin ───────────────────────────────────────────────────────────────────

const server: Plugin = async (_input) => {
  bootFromDisk();
  const proxyPort = await startProxy();
  probeModelsInBackground();

  return {
    // Override the agy provider's baseURL to point at our local proxy
    config: async (cfg) => {
      if (!cfg.provider) cfg.provider = {};

      const opts = ((cfg.provider[PROVIDER_ID]?.options ?? {}) as Record<string, unknown>);
      opts["baseURL"] = `http://127.0.0.1:${proxyPort}/v1beta`;
      opts["apiKey"]  = "oauth-via-plugin";

      const modelMap: Record<string, { name: string }> = {};
      for (const m of getAvailableModels()) modelMap[m.id] = { name: m.name };

      if (!cfg.provider[PROVIDER_ID]) {
        cfg.provider[PROVIDER_ID] = {
          name:    "Antigravity",
          npm:     "@ai-sdk/google",
          options: opts,
          models:  modelMap,
        } as unknown as typeof cfg.provider[string];
      } else {
        cfg.provider[PROVIDER_ID].options = opts;
        (cfg.provider[PROVIDER_ID] as unknown as Record<string, unknown>)["models"] = modelMap;
      }
    },

    // Google OAuth 2.0 with PKCE — browser is opened automatically
    auth: {
      provider: PROVIDER_ID,

      loader: async (getAuth) => {
        try {
          const auth = await getAuth();
          if (auth.type === "oauth") {
            state.accessToken  = auth.access;
            state.refreshToken = auth.refresh;
            state.projectId    = DEFAULT_PROJECT_ID;
            await refreshIfNeeded(auth.refresh, auth.expires, 120_000);
          }
        } catch { /* ignore */ }
        return {};
      },

      methods: [{
        type:      "oauth",
        label:     "Sign in with Google (Antigravity)",
        authorize: buildOAuthFlow,
      }],
    },

    // Supply models for the agy provider
    provider: {
      id: PROVIDER_ID,

      models: async (_provider, ctx) => {
        if (ctx.auth?.type === "oauth") {
          state.accessToken  = ctx.auth.access;
          state.refreshToken = ctx.auth.refresh;
          state.projectId    = DEFAULT_PROJECT_ID;
          await refreshIfNeeded(ctx.auth.refresh, ctx.auth.expires, 5 * 60_000);
        }

        const result: Record<string, ReturnType<typeof makeModel>> = {};
        for (const m of getAvailableModels()) {
          result[m.id] = makeModel(proxyPort, m.id, m.name, m.ctx, m.out, m.r);
        }
        return result;
      },
    },
  };
};

export default { id: PROVIDER_ID, server } satisfies PluginModule;

