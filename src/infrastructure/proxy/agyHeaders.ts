import { AGY_VERSION } from "../../domain/constants.js";

/**
 * Returns the HTTP headers expected by the Antigravity API, mirroring
 * the headers sent by the Antigravity IDE plugin binary.
 */
export function getAgyHeaders(): Record<string, string> {
  return {
    "User-Agent": `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Antigravity/${AGY_VERSION} Chrome/146.0.7680.72 Electron/41.0.2 Safari/537.36`,
    "X-Goog-Api-Client": "google-cloud-sdk vscode_cloudshelleditor/0.1",
    "Client-Metadata": JSON.stringify({
      ideType:    "ANTIGRAVITY",
      platform:   process.platform === "win32" ? "WINDOWS" : "MACOS",
      pluginType: "GEMINI",
    }),
  };
}

