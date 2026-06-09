import { readFileSync } from "node:fs";
import os from "node:os";
import type { StoragePort } from "../core/ports/storage.port.js";
import type { AuthCredentials } from "../core/domain/types.js";

export class FileStorageAdapter implements StoragePort {
  private authPath: string;

  constructor() {
    this.authPath = `${os.homedir()}/.local/share/opencode/auth.json`;
  }

  readAuth(): AuthCredentials | null {
    try {
      const data = JSON.parse(readFileSync(this.authPath, "utf-8"));
      return data["agy"] || null;
    } catch {
      return null;
    }
  }

  writeAuth(_auth: AuthCredentials): void {
    // Auth is managed by opencode's providers system
    // This is a read-only adapter for now
  }
}
