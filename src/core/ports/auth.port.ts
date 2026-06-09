import type { OAuthAuthorization, OAuthCallbackResult, RefreshResult, TokenResult } from "../domain/types.js";

export interface AuthPort {
  generatePKCE(): Promise<{ verifier: string; challenge: string }>;
  buildAuthorizationUrl(pkce: { challenge: string }, state: string): string;
  startCallbackServer(timeoutMs: number): Promise<{
    url: string;
    waitForCode: () => Promise<string>;
    close: () => void;
  }>;
  exchangeCode(code: string, verifier: string): Promise<TokenResult>;
  refreshToken(refresh: string): Promise<RefreshResult>;
}
