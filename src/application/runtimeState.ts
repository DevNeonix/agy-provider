import type { RuntimeState } from "../domain/auth.types.js";
import { DEFAULT_PROJECT_ID } from "../domain/constants.js";

/**
 * Shared mutable runtime state.
 * Populated at boot from auth.json and updated on every token refresh.
 */
export const state: RuntimeState = {
  accessToken: null,
  projectId: DEFAULT_PROJECT_ID,
  refreshToken: null,
};

