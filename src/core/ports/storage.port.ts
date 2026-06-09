import type { AuthCredentials } from "../domain/types.js";

export interface StoragePort {
  readAuth(): AuthCredentials | null;
  writeAuth(auth: AuthCredentials): void;
}
