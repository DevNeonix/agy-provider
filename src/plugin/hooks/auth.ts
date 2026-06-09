import type { AuthCredentials } from "../../core/domain/types.js";
import type { OAuthAdapter } from "../../adapters/oauth.adapter.js";
import type { AntigravityAdapter } from "../../adapters/antigravity.adapter.js";
import type { FileStorageAdapter } from "../../adapters/file.adapter.js";

export function createAuthHook(
  oauth: OAuthAdapter,
  antigravity: AntigravityAdapter,
  storage: FileStorageAdapter,
) {
  return {
    get: async (): Promise<AuthCredentials | null> => {
      return storage.readAuth();
    },
    set: async (_auth: AuthCredentials): Promise<void> => {},
    login: async (): Promise<boolean> => {
      const { verifier, challenge } = await oauth.generatePKCE();
      const state = Math.random().toString(36).slice(2);
      const authUrl = oauth.buildAuthorizationUrl({ challenge }, state);
      const server = await oauth.startCallbackServer(120_000);

      const fullUrl = authUrl;
      console.log("Open this URL in your browser to authenticate:\n");
      console.log(`  ${fullUrl}\n`);

      try {
        const code = await server.waitForCode();
        server.close();

        if (code === "TIMEOUT") {
          console.log("Authentication timed out after 2 minutes.");
          return false;
        }

        if (code.startsWith("ERROR:")) {
          console.log("Authentication error:", code.slice(6));
          return false;
        }

        const token = await oauth.exchangeCode(code, verifier);
        console.log("Authenticated as:", token.email || "unknown user");

        const projectId = await antigravity.discoverProjectId(token.access);

        storage.writeAuth({
          type: "google",
          access: token.access,
          refresh: token.refresh,
          expires: token.expires,
        });

        return true;
      } catch (error: any) {
        console.error("Authentication failed:", error.message);
        server.close();
        return false;
      }
    },
    logout: async (): Promise<void> => {
      storage.writeAuth({ type: "google", access: "", refresh: "", expires: 0 });
    },
  };
}
