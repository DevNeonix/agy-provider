export interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
}

export interface RuntimeState {
  accessToken: string | null;
  projectId: string;
  refreshToken: string | null;
}

export interface ParsedRefreshToken {
  refreshToken: string;
  projectId: string;
}

/**
 * The refresh token is stored as "{googleRefreshToken}|{projectId}".
 */
export function parseRefreshToken(raw: string): ParsedRefreshToken {
  const pipeIdx = raw.indexOf("|");
  if (pipeIdx === -1) return { refreshToken: raw, projectId: "" };
  return {
    refreshToken: raw.slice(0, pipeIdx),
    projectId: raw.slice(pipeIdx + 1),
  };
}

export function formatRefreshToken(refreshToken: string, projectId: string): string {
  return projectId ? `${refreshToken}|${projectId}` : refreshToken;
}

