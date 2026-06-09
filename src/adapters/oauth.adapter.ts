import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import type { AuthPort } from "../core/ports/auth.port.js";
import type { TokenResult, RefreshResult } from "../core/domain/types.js";
import { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, REDIRECT_URI, AUTH_PORT, SCOPES } from "../core/domain/constants.js";

function base64URLEncode(buffer: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(buffer)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function openBrowser(url: string): void {
  const platform = process.platform;
  const cmd = platform === "darwin" ? "open" : platform === "win32" ? "rundll32" : "xdg-open";
  const args = platform === "win32" ? ["url.dll,FileProtocolHandler", url] : [url];
  const child = spawn(cmd, args, { stdio: "ignore", detached: true });
  child.unref?.();
}

export class OAuthAdapter implements AuthPort {
  async generatePKCE(): Promise<{ verifier: string; challenge: string }> {
    const verifier = base64URLEncode(randomBytes(64).buffer);
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    return { verifier, challenge: base64URLEncode(hash) };
  }

  buildAuthorizationUrl(pkce: { challenge: string }, state: string): string {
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

  async startCallbackServer(timeoutMs: number): Promise<{
    url: string;
    waitForCode: () => Promise<string>;
    close: () => void;
  }> {
    let codeResolver: ((code: string) => void) | null = null;
    const timeoutHandle = setTimeout(() => {
      codeResolver?.("TIMEOUT");
      codeResolver = null;
    }, timeoutMs);

    const server = createServer((req, res) => {
      const reqUrl = new URL(req.url!, "http://localhost");
      if (reqUrl.pathname !== "/oauth-callback") {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      const code = reqUrl.searchParams.get("code");
      const error = reqUrl.searchParams.get("error");
      if (error) {
        res.writeHead(400);
        res.end(`OAuth error: ${error}`);
        codeResolver?.("ERROR:" + error);
        return;
      }
      if (!code) {
        res.writeHead(400);
        res.end("No code in callback");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(`<!DOCTYPE html><html><body><h1>Autenticado</h1><p>Ya puedes cerrar esta ventana.</p><script>window.close()</script></body></html>`);
      codeResolver?.(code);
    });

    return new Promise((resolve) => {
      server.listen(AUTH_PORT, "127.0.0.1", () => {
        resolve({
          url: `http://localhost:${AUTH_PORT}`,
          waitForCode: () => new Promise<string>((r) => { codeResolver = r; }),
          close: () => {
            clearTimeout(timeoutHandle);
            server.close();
          },
        });
      });
    });
  }

  async exchangeCode(code: string, verifier: string): Promise<TokenResult> {
    const body = new URLSearchParams({
      client_id: GOOGLE_CLIENT_ID,
      client_secret: GOOGLE_CLIENT_SECRET,
      code,
      grant_type: "authorization_code",
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
    });

    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });

    if (!res.ok) {
      const err = await res.text();
      throw new Error(`Token exchange failed: ${err}`);
    }

    const data: any = await res.json();
    if (!data.refresh_token) throw new Error("No refresh token in response");

    let email: string | undefined;
    try {
      const userRes = await fetch("https://www.googleapis.com/oauth2/v1/userinfo?alt=json", {
        headers: { Authorization: `Bearer ${data.access_token}` },
      });
      if (userRes.ok) {
        const userData: any = await userRes.json();
        email = userData.email;
      }
    } catch {}

    return {
      access: data.access_token,
      refresh: data.refresh_token,
      expires: Date.now() + data.expires_in * 1000,
      email,
    };
  }

  async refreshToken(refresh: string): Promise<RefreshResult> {
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refresh,
      client_id: GOOGLE_CLIENT_ID,
      client_secret: GOOGLE_CLIENT_SECRET,
    });

    const res = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });

    if (!res.ok) {
      const err = await res.text();
      throw new Error(`Token refresh failed: ${err}`);
    }

    const data: any = await res.json();
    return {
      access: data.access_token,
      expires: Date.now() + data.expires_in * 1000,
    };
  }
}
