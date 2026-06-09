import * as http from "node:http";
import { handleProxyRequest } from "./handler.js";

/**
 * Starts the local proxy server on an OS-assigned port.
 * Returns the port number once the server is listening.
 */
export function startProxy(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        await handleProxyRequest(req, res);
      } catch (err) {
        if (!res.headersSent) {
          res.writeHead(500, { "Content-Type": "application/json" });
        }
        res.end(JSON.stringify({ error: String(err) }));
      }
    });

    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      resolve(port);
    });
  });
}

