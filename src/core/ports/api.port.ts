import type { AntigravityRequestBody, AntigravityResponse, LoadCodeAssistResponse, QuotaResponse } from "../domain/types.js";

export interface ApiPort {
  discoverProjectId(accessToken: string): Promise<string>;
  generateContent(accessToken: string, projectId: string, body: AntigravityRequestBody): Promise<AntigravityResponse>;
  fetchQuota(accessToken: string, projectId: string): Promise<QuotaResponse | null>;
}
