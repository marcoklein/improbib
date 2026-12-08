import { createHash } from "crypto";
import type { NormalizedElement } from "./normalized-schema";

/**
 * Per-pair verdict store for the dedup LLM matcher (ADR-0021).
 *
 * The matcher's LLM pass is nondeterministic (fallback model chains,
 * server-side variance), so re-scoring all candidate pairs on every run made
 * machine merges oscillate: a pair merged at 0.9 one night could score 0.8
 * the next and vanish. Stage 1 and the works stage already cache per content
 * hash; this is the missing piece for Stage 4. A pair is decided once and the
 * verdict is reused on every later run, until one of the two pages actually
 * changes or the model chain changes.
 */

export interface PairVerdictEntry {
  /**
   * Fingerprint of the element whose identifier sorts first in the pair key,
   * so a verdict is readable without knowing which side asked.
   */
  fpFirst: string;
  /** Fingerprint of the element whose identifier sorts second. */
  fpSecond: string;
  /**
   * The matcher's confidence. `0` is a real verdict — the matcher saw the
   * pair and decided "no match" — and must not be confused with a miss.
   */
  confidence: number;
  /** The model that produced the verdict, for audit. */
  model?: string;
  scoredAt: string;
}

export interface PairCache {
  /** The model chain the stored verdicts were produced with. */
  chain: string;
  entries: Map<string, PairVerdictEntry>;
}

interface PairCacheFile {
  version: 1;
  chain: string;
  pairs: Record<string, PairVerdictEntry>;
}

/** Unordered pair identity, same format as `loadSeparatePairs`. */
export function pairKey(aId: string, bId: string): string {
  return [aId, bId].sort().join("|");
}

/**
 * The content a match verdict refers to: exactly the fields the matcher
 * prompt sees. A change to anything else (summary, tips, …) cannot change
 * the matcher's answer and must not invalidate the verdict.
 */
export function pairFingerprint(element: NormalizedElement): string {
  return createHash("md5")
    .update(
      JSON.stringify({
        name: element.name,
        description: element.normalized.description,
        mechanics: element.normalized.mechanics.map((m) => m.name),
        skills: [...element.normalized.skills],
      })
    )
    .digest("hex");
}

export function createPairCache(chain: string): PairCache {
  return { chain, entries: new Map() };
}

/**
 * A model chain change replaces the matcher itself: all stored verdicts are
 * void at once instead of leaking a mix of old and new model opinions.
 */
export async function loadPairCache(
  filePath: string,
  chain: string
): Promise<PairCache> {
  const file = Bun.file(filePath);
  if (!(await file.exists())) return createPairCache(chain);
  try {
    const data = (await file.json()) as PairCacheFile;
    if (data.version !== 1 || data.chain !== chain) {
      return createPairCache(chain);
    }
    return {
      chain,
      entries: new Map(Object.entries(data.pairs ?? {})),
    };
  } catch {
    return createPairCache(chain);
  }
}

export async function savePairCache(
  filePath: string,
  cache: PairCache
): Promise<void> {
  const pairs: Record<string, PairVerdictEntry> = {};
  for (const [key, entry] of cache.entries) pairs[key] = entry;
  const data: PairCacheFile = { version: 1, chain: cache.chain, pairs };
  await Bun.write(filePath, JSON.stringify(data, null, 2) + "\n");
}

/** The stored confidence, or null when no valid verdict exists. */
export function resolvePairVerdict(
  cache: PairCache,
  aId: string,
  bId: string,
  fpA: string,
  fpB: string
): number | null {
  const entry = cache.entries.get(pairKey(aId, bId));
  if (!entry) return null;
  const [wantFirst, wantSecond] = aId < bId ? [fpA, fpB] : [fpB, fpA];
  if (entry.fpFirst !== wantFirst || entry.fpSecond !== wantSecond) {
    return null;
  }
  return entry.confidence;
}

export function recordPairVerdict(
  cache: PairCache,
  aId: string,
  bId: string,
  fpA: string,
  fpB: string,
  confidence: number,
  model?: string
): void {
  const [fpFirst, fpSecond] = aId < bId ? [fpA, fpB] : [fpB, fpA];
  cache.entries.set(pairKey(aId, bId), {
    fpFirst,
    fpSecond,
    confidence,
    model,
    scoredAt: new Date().toISOString(),
  });
}
