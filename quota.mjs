#!/usr/bin/env node
import { readFileSync } from "node:fs";
import os from "node:os";

const authPath = `${os.homedir()}/.local/share/opencode/auth.json`;

async function refreshToken(refresh) {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refresh,
      client_id: "1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com",
      client_secret: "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",
    }),
  });
  if (!res.ok) return null;
  const data = await res.json();
  return data.access_token;
}

async function discoverProjectId(token) {
  const res = await fetch("https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "google-api-nodejs-client/9.15.1",
      "Client-Metadata": "ideType=IDE_UNSPECIFIED,platform=PLATFORM_UNSPECIFIED,pluginType=GEMINI",
    },
    body: JSON.stringify({ metadata: { ideType: "ANTIGRAVITY", platform: "PLATFORM_UNSPECIFIED", pluginType: "GEMINI" } }),
  });
  if (!res.ok) return "rising-fact-p41fc";
  const data = await res.json();
  return data.cloudaicompanionProject || "rising-fact-p41fc";
}

async function fetchQuota(token, projectId) {
  const res = await fetch("https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "antigravity/1.19.4 darwin/arm64",
    },
    body: JSON.stringify({ project: projectId }),
  });
  if (!res.ok) {
    console.error(`Error: HTTP ${res.status}`);
    return;
  }
  const data = await res.json();

  console.log("\n  Antigravity Quota Usage\n");

  if (!data.buckets || data.buckets.length === 0) {
    console.log("  No quota data available.\n");
    return;
  }

  for (const b of data.buckets) {
    const pct = Math.round((1 - b.remainingFraction) * 100);
    const reset = new Date(b.resetTime).toLocaleString("es-ES", { timeZone: "UTC", hour12: false });
    const filled = Math.round(pct / 5);
    const bar = "\u2588".repeat(filled) + "\u2591".repeat(Math.max(0, 20 - filled));
    console.log(`  ${b.displayName} (${b.window})`);
    console.log(`  ${bar} ${pct}% used`);
    console.log(`  Resets: ${reset} UTC\n`);
  }
}

async function main() {
  let auth;
  try {
    auth = JSON.parse(readFileSync(authPath, "utf-8"))["agy"];
  } catch {
    console.error("No auth found. Run: opencode providers login -p agy");
    process.exit(1);
  }

  if (!auth?.access) {
    console.error("No access token. Run: opencode providers login -p agy");
    process.exit(1);
  }

  let token = auth.access;

  if (Date.now() >= auth.expires * 1000 - 60000 && auth.refresh) {
    const refreshed = await refreshToken(auth.refresh);
    if (refreshed) token = refreshed;
  }

  const projectId = await discoverProjectId(token);
  await fetchQuota(token, projectId);
}

main();
