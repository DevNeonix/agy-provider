/** OpenCode provider ID — must match the key used in opencode.json + auth.json */
export const PROVIDER_ID = "agy";

/** OAuth app credentials from Antigravity CLI binary */
export const CLIENT_ID =
  "1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com";
export const CLIENT_SECRET = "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";

/**
 * Fixed OAuth callback port matching the reference implementation.
 * Google OAuth only allows pre-registered redirect URIs.
 */
export const OAUTH_PORT = 51121;
export const OAUTH_REDIRECT_URI = `http://localhost:${OAUTH_PORT}/oauth-callback`;

/**
 * Antigravity API endpoints (fallback order: daily → autopush → prod).
 * Mirrors the CLIProxy/Vibeproxy fallback chain.
 */
export const ENDPOINTS = [
  "https://daily-cloudcode-pa.sandbox.googleapis.com",
  "https://autopush-cloudcode-pa.sandbox.googleapis.com",
  "https://cloudcode-pa.googleapis.com",
] as const;

/** Antigravity CLI version embedded in User-Agent */
export const AGY_VERSION = "2.0.11";

/** OAuth scopes required by Antigravity */
export const OAUTH_SCOPES = [
  "https://www.googleapis.com/auth/cloud-platform",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
  "https://www.googleapis.com/auth/cclog",
  "https://www.googleapis.com/auth/experimentsandconfigs",
] as const;

/** Default fallback project ID */
export const DEFAULT_PROJECT_ID = "rising-fact-p41fc";

