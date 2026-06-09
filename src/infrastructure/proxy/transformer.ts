/**
 * Strip Antigravity-specific `thoughtSignature` blobs from response parts,
 * BUT only from thought/text parts — NOT from functionCall parts.
 *
 * Why: Antigravity attaches thoughtSignature to functionCall parts to link them
 * to the preceding thinking chunk. If we strip it there, the next request that
 * replays the conversation history will be rejected with:
 *   "Function call is missing a thought_signature in functionCall parts."
 *
 * We still remove it from thought/text parts because @ai-sdk/google doesn't
 * understand the opaque compressed bytes and ignoring them is safe there.
 */
export function stripThoughtSignature(obj: Record<string, unknown>): void {
  const candidates = obj["candidates"] as Array<{
    content?: { parts?: Array<Record<string, unknown>> };
  }> | undefined;
  if (!Array.isArray(candidates)) return;
  for (const cand of candidates) {
    const parts = cand.content?.parts;
    if (!Array.isArray(parts)) continue;
    for (const part of parts) {
      // Keep thoughtSignature on functionCall parts — the API requires it in
      // subsequent turns to correctly attribute which thought drove the call.
      if ("functionCall" in part) continue;
      delete part["thoughtSignature"];
    }
  }
}

/**
 * Recursively sanitize JSON Schema objects for the Antigravity API
 * (Gemini v1internal proto).
 *
 * Issues fixed:
 * 1. `anyOf`/`oneOf` with null variant → `{ ...schema, nullable: true }`.
 * 2. Boolean/number enum values → coerced to strings.
 * 3. JSON Schema meta-schemas `true`/`false` → `{}`/`{not:{}}`.
 * 4. Unsupported keywords (`allOf`, `$ref`, `if/then/else`, etc.) → removed.
 */
export function sanitizeSchema(val: unknown): unknown {
  if (val === true)  return {};
  if (val === false) return { not: {} };
  if (val === null || typeof val !== "object") return val;
  if (Array.isArray(val)) return val.map(sanitizeSchema);

  let obj = val as Record<string, unknown>;

  // ── Normalize anyOf / oneOf ────────────────────────────────────────────────
  for (const unionKey of ["anyOf", "oneOf"] as const) {
    const variants = obj[unionKey];
    if (!Array.isArray(variants) || variants.length === 0) continue;

    const isNullSchema = (v: unknown) =>
      v !== null &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      (v as Record<string, unknown>)["type"] === "null";

    const nonNull = variants.filter((v) => !isNullSchema(v));
    const hasNull  = nonNull.length < variants.length;

    const merged: Record<string, unknown> = { ...obj };
    delete merged[unionKey];
    if (hasNull) merged["nullable"] = true;

    if (nonNull.length === 1) {
      obj = { ...merged, ...(nonNull[0] as Record<string, unknown>) };
    } else if (nonNull.length === 0) {
      obj = { nullable: true };
    } else {
      if (hasNull) merged[unionKey] = nonNull;
      obj = merged;
    }
    break;
  }

  // ── Build sanitized output ─────────────────────────────────────────────────
  // "nullable" causes "Starting an object on a scalar field" errors because
  // the v1internal proto Schema does NOT include a nullable field.
  const SKIP = new Set([
    "nullable",
    "allOf", "not", "if", "then", "else",
    "$ref", "$schema", "$id", "definitions", "$defs",
  ]);

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (SKIP.has(k)) continue;
    if (k === "enum" && Array.isArray(v)) {
      out[k] = v.map((item) =>
        item !== null && typeof item !== "string" ? String(item) : item,
      );
      continue;
    }
    out[k] = sanitizeSchema(v);
  }
  return out;
}

