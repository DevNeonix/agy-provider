/**
 * Capabilities registry for known Antigravity model IDs.
 * Used by the probe system to attach accurate metadata (context window,
 * output limit, reasoning) to models that are confirmed working.
 *
 * NOTE: Antigravity has no model-listing API. New models are discovered
 * automatically by probing candidate IDs generated from naming patterns.
 * Add entries here only to supply accurate capability metadata — unknown
 * models fall back to sensible defaults.
 */
export const KNOWN_CAPABILITIES: Record<string, {
  name: string;
  ctx: number;
  out: number;
  r: boolean;
}> = {
  // ── Gemini 3.5 Flash ──────────────────────────────────────────────────────
  "gemini-3.5-flash-low":     { name: "Gemini 3.5 Flash (Low)",      ctx: 1_000_000, out: 65_536, r: true  },
  "gemini-3-flash":           { name: "Gemini 3.5 Flash (Medium)",    ctx: 1_000_000, out: 65_536, r: false },
  "gemini-3.5-flash-medium":  { name: "Gemini 3.5 Flash (Medium)",    ctx: 1_000_000, out: 65_536, r: false },
  "gemini-3.5-flash-high":    { name: "Gemini 3.5 Flash (High)",      ctx: 1_000_000, out: 65_536, r: true  },
  // ── Gemini 3.1 Pro ────────────────────────────────────────────────────────
  "gemini-3.1-pro-low":       { name: "Gemini 3.1 Pro (Low)",         ctx: 2_000_000, out: 65_536, r: true  },
  "gemini-3.1-pro-high":      { name: "Gemini 3.1 Pro (High)",        ctx: 2_000_000, out: 65_536, r: true  },
  // ── Claude ────────────────────────────────────────────────────────────────
  "claude-sonnet-4-6":        { name: "Claude Sonnet 4.6 (Thinking)", ctx: 200_000,   out: 16_384, r: true  },
  "claude-opus-4-6-thinking": { name: "Claude Opus 4.6 (Thinking)",   ctx: 200_000,   out: 16_384, r: true  },
  // ── GPT-OSS ───────────────────────────────────────────────────────────────
  "gpt-oss-120b-medium":      { name: "GPT-OSS 120B (Medium)",        ctx: 128_000,   out: 16_384, r: false },
};

/**
 * Infers display name and capabilities for a model ID we haven't seen before.
 * Covers Antigravity's tiered naming: {family}-{version}-{tier}
 */
export function inferCapabilities(id: string): {
  name: string;
  ctx: number;
  out: number;
  r: boolean;
} {
  // Claude models
  if (id.startsWith("claude")) {
    const pretty = id.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
    return { name: pretty, ctx: 200_000, out: 16_384, r: true };
  }
  // GPT-OSS models
  if (id.startsWith("gpt-oss")) {
    const pretty = id.toUpperCase().replace(/-/g, " ");
    return { name: pretty, ctx: 128_000, out: 16_384, r: false };
  }
  // Gemini models — infer tier from suffix
  const tierMatch = id.match(/-(low|medium|high)$/);
  const tier = tierMatch?.[1];
  const isReasoning = tier === "low" || tier === "high";
  const isPro       = id.includes("-pro");
  const pretty      = id
    .replace("gemini-", "Gemini ")
    .replace(/-/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
  return {
    name: pretty,
    ctx:  isPro ? 2_000_000 : 1_000_000,
    out:  65_536,
    r:    isReasoning,
  };
}

/**
 * Generates the full list of candidate model IDs to probe on startup.
 *
 * Covers:
 * - All IDs in KNOWN_CAPABILITIES
 * - Future version patterns (e.g. gemini-4-flash-low, gemini-4.1-pro-high)
 *
 * The probe will silently discard any that the API rejects, so it's safe
 * to include speculative IDs here.
 */
export function generateCandidateIds(): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];

  function add(id: string) {
    if (!seen.has(id)) { seen.add(id); ids.push(id); }
  }

  // Start with all known IDs
  for (const id of Object.keys(KNOWN_CAPABILITIES)) add(id);

  // Generate speculative candidates from naming patterns
  // Antigravity pattern: gemini-{maj}[-{min}]-{family}-{tier}
  const majors   = [2, 3, 4, 5];
  const minors   = [0, 1, 2, 3, 5];
  const families = ["flash", "pro", "ultra"];
  const tiers    = ["low", "medium", "high"];

  for (const maj of majors) {
    for (const fam of families) {
      for (const tier of tiers) {
        // e.g. gemini-4-flash-low
        add(`gemini-${maj}-${fam}-${tier}`);
        // e.g. gemini-4-flash (without tier)
        add(`gemini-${maj}-${fam}`);
      }
      for (const min of minors) {
        for (const tier of tiers) {
          // e.g. gemini-4.1-flash-low
          add(`gemini-${maj}.${min}-${fam}-${tier}`);
        }
        // e.g. gemini-4.1-flash
        add(`gemini-${maj}.${min}-${fam}`);
      }
    }
  }

  // Common Claude and GPT-OSS variant patterns
  const claudeVariants = [
    "claude-sonnet-4", "claude-opus-4", "claude-haiku-4",
    "claude-sonnet-4-6", "claude-opus-4-6", "claude-opus-4-6-thinking",
    "claude-sonnet-4-thinking", "claude-opus-4-thinking",
    "claude-sonnet-5", "claude-opus-5", "claude-sonnet-5-thinking",
  ];
  const gptVariants = [
    "gpt-oss-120b-medium", "gpt-oss-120b-high", "gpt-oss-120b-low",
    "gpt-oss-72b-medium",  "gpt-oss-72b-high",
  ];
  for (const id of [...claudeVariants, ...gptVariants]) add(id);

  return ids;
}

/** Legacy shim — kept so existing code that imports STATIC_MODELS still compiles. */
export const STATIC_MODELS = Object.entries(KNOWN_CAPABILITIES).map(([id, c]) => ({
  id, ...c,
})) as ReadonlyArray<{ id: string; name: string; ctx: number; out: number; r: boolean }>;

export type StaticModel = typeof STATIC_MODELS[number];
