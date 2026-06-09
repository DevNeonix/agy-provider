import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { PROVIDER_ID, DEFAULT_PROJECT_ID } from "../domain/constants.js";
import { state } from "./runtimeState.js";
import { refreshAccessToken } from "../infrastructure/auth/tokenRefresh.js";

const AUTH_PATH = path.join(
  os.homedir(),
  ".local",
  "share",
  "opencode",
  "auth.json",
);

/**
 * Reads auth.json, populates the runtime state, and auto-refreshes the access
 * token if it is expired or expiring within the next 5 minutes.
 */
export function bootFromDisk(): void {
  try {
    const raw = JSON.parse(fs.readFileSync(AUTH_PATH, "utf8")) as Record<
      string,
      { type?: string; access?: string; refresh?: string; expires?: number }
    >;
    const entry = raw[PROVIDER_ID];
    if (!entry || entry.type !== "oauth") return;

    if (entry.access)   state.accessToken  = entry.access;
    if (entry.refresh)  state.refreshToken = entry.refresh;
    state.projectId = DEFAULT_PROJECT_ID;

    const expiresIn = (entry.expires ?? 0) - Date.now();
    if (expiresIn < 5 * 60_000 && entry.refresh) {
      console.error("[agy] Boot: token expired or expiring soon — refreshing…");
      refreshAccessToken(entry.refresh)
        .then((t) => {
          if (!t) { console.error("[agy] Boot refresh failed"); return; }
          state.accessToken = t.access_token;
          try {
            const updated = JSON.parse(fs.readFileSync(AUTH_PATH, "utf8")) as Record<string, unknown>;
            updated[PROVIDER_ID] = {
              ...(updated[PROVIDER_ID] as Record<string, unknown>),
              access:  t.access_token,
              expires: Date.now() + t.expires_in * 1_000,
            };
            fs.writeFileSync(AUTH_PATH, JSON.stringify(updated, null, 2));
            console.error("[agy] Boot refresh OK — auth.json updated");
          } catch {
            console.error("[agy] Boot refresh OK (could not persist)");
          }
        })
        .catch((e) => console.error("[agy] Boot refresh error:", e));
    }
  } catch {
    /* auth.json not found or unparseable — OK on first run */
  }
}

/**
 * Refreshes the access token if it will expire within the given threshold.
 * Updates runtime state in-place.
 */
export async function refreshIfNeeded(
  refresh: string,
  expiresAt: number,
  thresholdMs = 2 * 60_000,
): Promise<void> {
  if (expiresAt - Date.now() >= thresholdMs) return;
  const t = await refreshAccessToken(refresh).catch(() => null);
  if (t) state.accessToken = t.access_token;
}

