import { CLIENT_ID, CLIENT_SECRET } from "../../domain/constants.js";
import { parseRefreshToken } from "../../domain/auth.types.js";
import type { TokenResponse } from "../../domain/auth.types.js";

/**
 * Exchanges a refresh token for a new access token using the Google OAuth
 * token endpoint.
 */
export async function refreshAccessToken(rawRefreshToken: string): Promise<TokenResponse | null> {
  const { refreshToken } = parseRefreshToken(rawRefreshToken);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        refresh_token:  refreshToken,
        client_id:      CLIENT_ID,
        client_secret:  CLIENT_SECRET,
        grant_type:     "refresh_token",
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      console.error(`[agy] Token refresh failed: ${res.status}`);
      return null;
    }
    return (await res.json()) as TokenResponse;
  } finally {
    clearTimeout(timer);
  }
}

