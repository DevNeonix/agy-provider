export interface ModelEntry {
  id: string;
  apiModel: string;
  name: string;
  context: number;
  output: number;
  isThinking?: boolean;
}

export interface AuthCredentials {
  type: string;
  access: string;
  refresh?: string;
  expires: number;
}

export interface TokenResult {
  access: string;
  refresh: string;
  expires: number;
  email?: string;
}

export interface RefreshResult {
  access: string;
  expires: number;
}

export interface OAuthAuthorization {
  url: string;
  verifier: string;
  projectId: string;
}

export interface OAuthCallbackResult {
  type: "success" | "failed";
  refresh?: string;
  access?: string;
  expires?: number;
}

export interface QuotaBucket {
  displayName: string;
  window: string;
  remainingFraction: number;
  resetTime: string;
}

export interface QuotaResponse {
  buckets: QuotaBucket[];
}

export interface AntigravityRequestBody {
  project: string;
  model: string;
  request: {
    contents: Array<{
      role: string;
      parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }>;
    }>;
    systemInstruction?: { parts: Array<{ text: string }> };
    generationConfig?: Record<string, unknown>;
  };
  userAgent: string;
  requestId: string;
}

export interface AntigravityResponse {
  response?: {
    candidates: Array<{
      content?: {
        role: string;
        parts: Array<{ text?: string; thoughtSignature?: string }>;
      };
      finishReason?: string;
    }>;
    usageMetadata?: {
      promptTokenCount: number;
      candidatesTokenCount: number;
      totalTokenCount: number;
    };
    modelVersion?: string;
  };
  candidates?: Array<{
    content?: {
      role: string;
      parts: Array<{ text?: string }>;
    };
    finishReason?: string;
  }>;
  usageMetadata?: {
    promptTokenCount: number;
    candidatesTokenCount: number;
    totalTokenCount: number;
  };
}

export interface OpenAIResponse {
  id: string;
  object: string;
  created: number;
  model: string;
  choices: Array<{
    index: number;
    message: { role: string; content: string };
    finish_reason: string;
  }>;
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}

export interface LoadCodeAssistResponse {
  cloudaicompanionProject?: string;
}
