import type { ApiPort } from "../core/ports/api.port.js";
import type { AntigravityRequestBody, AntigravityResponse, QuotaResponse } from "../core/domain/types.js";
import { ANTIGRAVITY_BASE, DEFAULT_PROJECT_ID, ANTIGRAVITY_HEADERS, GEMINI_CLI_HEADERS } from "../core/domain/constants.js";

export class AntigravityAdapter implements ApiPort {
  async discoverProjectId(accessToken: string): Promise<string> {
    try {
      const resp = await fetch(`${ANTIGRAVITY_BASE}/v1internal:loadCodeAssist`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          ...GEMINI_CLI_HEADERS,
        },
        body: JSON.stringify({
          metadata: {
            ideType: "ANTIGRAVITY",
            platform: "PLATFORM_UNSPECIFIED",
            pluginType: "GEMINI",
          },
        }),
      });

      if (!resp.ok) return DEFAULT_PROJECT_ID;
      const data: any = await resp.json();
      return data.cloudaicompanionProject || DEFAULT_PROJECT_ID;
    } catch {
      return DEFAULT_PROJECT_ID;
    }
  }

  async generateContent(
    accessToken: string,
    projectId: string,
    body: AntigravityRequestBody,
  ): Promise<AntigravityResponse> {
    const resp = await fetch(`${ANTIGRAVITY_BASE}/v1internal:generateContent`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
        ...ANTIGRAVITY_HEADERS,
      },
      body: JSON.stringify(body),
    });

    if (!resp.ok) {
      const errText = await resp.text();
      const errJson = (() => { try { return JSON.parse(errText); } catch { return {}; } })();
      const errMsg = errJson.error?.message || errText;
      throw new Error(`Antigravity API (${resp.status}): ${errMsg}`);
    }

    return resp.json();
  }

  async generateContentStream(
    accessToken: string,
    projectId: string,
    body: AntigravityRequestBody,
  ): Promise<Response> {
    return fetch(`${ANTIGRAVITY_BASE}/v1internal:generateContent?alt=sse`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
        ...ANTIGRAVITY_HEADERS,
      },
      body: JSON.stringify(body),
    });
  }

  async fetchQuota(accessToken: string, projectId: string): Promise<QuotaResponse | null> {
    try {
      const r = await fetch(`${ANTIGRAVITY_BASE}/v1internal:retrieveUserQuotaSummary`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
          "User-Agent": ANTIGRAVITY_HEADERS["User-Agent"],
        },
        body: JSON.stringify({ project: projectId }),
      });
      if (!r.ok) return null;
      return r.json();
    } catch {
      return null;
    }
  }
}
