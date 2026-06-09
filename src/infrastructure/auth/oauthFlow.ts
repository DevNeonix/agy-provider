import * as crypto from "node:crypto";
import * as http from "node:http";
import { exec } from "node:child_process";
import {
  CLIENT_ID,
  CLIENT_SECRET,
  OAUTH_PORT,
  OAUTH_REDIRECT_URI,
  OAUTH_SCOPES,
  DEFAULT_PROJECT_ID,
} from "../../domain/constants.js";
import { formatRefreshToken } from "../../domain/auth.types.js";
import type { TokenResponse } from "../../domain/auth.types.js";
import { state } from "../../application/runtimeState.js";

// ─── Browser opener ───────────────────────────────────────────────────────────

function openBrowser(url: string): void {
  const cmd =
    process.platform === "darwin" ? `open "${url}"` :
    process.platform === "win32"  ? `start "" "${url}"` :
                                    `xdg-open "${url}"`;
  exec(cmd, (err) => {
    if (err) console.error("[agy] Could not open browser:", err.message);
  });
}

// ─── OAuth callback server ────────────────────────────────────────────────────

function startCallbackServer(): {
  server: http.Server;
  codePromise: Promise<string>;
} {
  let resolveCode!: (code: string) => void;
  let rejectCode!:  (e: Error)    => void;
  const codePromise = new Promise<string>((res, rej) => {
    resolveCode = res;
    rejectCode  = rej;
  });

  const server = http.createServer((req, res) => {
    try {
      const u = new URL(req.url ?? "/", "http://localhost");
      if (u.pathname !== "/oauth-callback") {
        res.writeHead(404);
        res.end();
        return;
      }
      const err  = u.searchParams.get("error");
      const code = u.searchParams.get("code");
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
      res.writeHead(500);
      res.end();
      rejectCode(e instanceof Error ? e : new Error(String(e)));
    }
  });

  return { server, codePromise };
}

// ─── Token exchange ───────────────────────────────────────────────────────────

async function exchangeCodeForTokens(
  code: string,
  verifier: string,
): Promise<(TokenResponse & { refresh_token?: string }) | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
        "Accept":       "*/*",
        "User-Agent":   "google-api-nodejs-client/9.15.1",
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
    });
    if (!res.ok) return null;
    return (await res.json()) as TokenResponse & { refresh_token?: string };
  } finally {
    clearTimeout(timer);
  }
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Builds the Google OAuth authorization URL (PKCE), spins up the local
 * callback server, and immediately opens the user's default browser.
 *
 * Returns { url, callback } compatible with OpenCode's oauth method shape.
 */
export async function buildOAuthFlow(): Promise<{
  url: string;
  instructions: string;
  method: "auto";
  callback: () => Promise<
    | { type: "success"; access: string; refresh: string; expires: number }
    | { type: "failed" }
  >;
}> {
  const verifier    = crypto.randomBytes(32).toString("base64url");
  const challenge   = crypto.createHash("sha256").update(verifier).digest("base64url");
  const oauthState  = crypto.randomBytes(16).toString("hex");

  const { server, codePromise } = startCallbackServer();

  await new Promise<void>((resolve, reject) => {
    server.on("error", reject);
    server.listen(OAUTH_PORT, "127.0.0.1", resolve);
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

  // Open the browser automatically — the user should not have to copy/paste
  openBrowser(authUrl.toString());

  return {
    url:          authUrl.toString(),
    instructions: "Sign in with the Google account that has Antigravity access. Your browser will open automatically.",
    method:       "auto",

    callback: async () => {
      try {
        const code = await Promise.race([
          codePromise,
          new Promise<never>((_, rej) =>
            setTimeout(() => rej(new Error("OAuth timeout after 5 minutes")), 5 * 60_000),
          ),
        ]);
        server.close();

        const tokens = await exchangeCodeForTokens(code, verifier);
        if (!tokens?.refresh_token) return { type: "failed" };

        const projectId     = DEFAULT_PROJECT_ID;
        const storedRefresh = formatRefreshToken(tokens.refresh_token, projectId);

        state.accessToken  = tokens.access_token;
        state.refreshToken = storedRefresh;
        state.projectId    = projectId;

        return {
          type:    "success",
          access:  tokens.access_token,
          refresh: storedRefresh,
          expires: Date.now() + tokens.expires_in * 1_000,
        };
      } catch (err) {
        console.error("[agy] OAuth callback error:", err);
        server.close();
        return { type: "failed" };
      }
    },
  };
}

