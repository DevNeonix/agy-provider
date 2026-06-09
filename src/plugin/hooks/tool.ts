import type { StoragePort } from "../../core/ports/storage.port.js";
import type { OAuthAdapter } from "../../adapters/oauth.adapter.js";
import type { AntigravityAdapter } from "../../adapters/antigravity.adapter.js";
import type { QuotaResponse } from "../../core/domain/types.js";

export function createToolHook(
  storage: StoragePort,
  oauth: OAuthAdapter,
  antigravity: AntigravityAdapter,
) {
  return {
    tools: [
      {
        id: "quote",
        description: "Show Antigravity API quota usage for the authenticated user",
        parameters: {
          type: "object",
          properties: {},
          required: [],
        },
        execute: async (): Promise<string> => {
          const auth = storage.readAuth();
          if (!auth) return "Not authenticated. Run `opencode auth login`.";

          const now = Date.now();
          if (auth.expires <= now + 60_000 && auth.refresh) {
            const refreshed = await oauth.refreshToken(auth.refresh);
            auth.access = refreshed.access;
            auth.expires = refreshed.expires;
            storage.writeAuth(auth);
          }

          const projectId = await antigravity.discoverProjectId(auth.access);
          const quota: QuotaResponse | null = await antigravity.fetchQuota(auth.access, projectId);

          if (!quota || !quota.buckets || quota.buckets.length === 0) {
            return "Could not retrieve quota information. The user may not have been enrolled yet.";
          }

          const lines = quota.buckets.map((b: any) => {
            const pct = Math.round(b.remainingFraction * 100);
            return `• ${b.displayName} (${b.window}): ${pct}% remaining — resets ${b.resetTime}`;
          });

          return `Antigravity Quota:\n\n${lines.join("\n")}`;
        },
      },
    ],
  };
}
