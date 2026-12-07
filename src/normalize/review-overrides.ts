import { existsSync } from "node:fs";
import { join } from "node:path";
import type { NormalizedElement } from "./normalized-schema";

/**
 * The committed override file, resolved from the repository root with the
 * process working directory as a fallback.
 *
 * The server chdirs into STORAGE_PATH, where no copy of the file exists. A
 * cwd-only path silently applied no overrides in production — the committed
 * file in the image is the source of truth.
 */
export function reviewOverridesPath(): string {
  const modulePath = join(import.meta.dir, "..", "..", "review-overrides.json");
  if (existsSync(modulePath)) return modulePath;
  return join(process.cwd(), "review-overrides.json");
}

/**
 * Human review corrections to machine-made merge decisions, stored in
 * `review-overrides.json` (repo root) and applied at assembly time.
 *
 * Two override families act on the artifact:
 *
 * - `reject_match` / `add_match` rewrite the `relatedIdentifiers` pairs
 *   before `buildWorks` clusters them, so a rejected pair can never end up
 *   in one work and an added pair always does.
 * - `add_variationOf` feeds the work-level parent links: the child page
 *   becomes a standalone variation of the parent work.
 *
 * The file format (version 1) also parses the edge-oriented override types
 * from the removed graph layer (`remove_edge`, `add_edge`, `add_requires`,
 * …); they no longer have an application step and are ignored.
 */
interface DedupOverride {
  type: "reject_match" | "add_match";
  elementA: string;
  elementB: string;
  note?: string;
  contentHashes?: Record<string, string>;
}

interface VariationOfOverride {
  type: "add_variationOf" | "remove_variationOf";
  fromElementId: string;
  toElementId: string;
  note?: string;
}

type LegacyEdgeOverride = {
  type:
    | "remove_edge"
    | "add_edge"
    | "add_requires"
    | "remove_requires"
    | "add_buildsOn"
    | "remove_buildsOn";
  [key: string]: unknown;
};

export type Override = DedupOverride | VariationOfOverride | LegacyEdgeOverride;

export function isDedupOverride(
  override: Override,
): override is DedupOverride {
  return override.type === "reject_match" || override.type === "add_match";
}

export function isVariationOfOverride(
  override: Override,
): override is VariationOfOverride {
  return (
    override.type === "add_variationOf" || override.type === "remove_variationOf"
  );
}

interface OverrideFile {
  version: 1;
  overrides: Override[];
}

export interface OverrideStats {
  applied: number;
  stale: number;
  staleDetails: string[];
}

function checkContentHash(
  elementId: string,
  storedHash: string | undefined,
  currentHash: string | undefined,
): boolean {
  if (!storedHash) return true;
  if (!currentHash) return true;
  return storedHash === currentHash;
}

/**
 * Applies reject_match / add_match to the in-memory `relatedIdentifiers`.
 * Mutates the passed elements; a stale content hash skips the override so a
 * re-extracted page is re-reviewed instead of silently corrected.
 */
export function applyDedupOverrides(
  elements: NormalizedElement[],
  overrides: Override[],
): { elements: NormalizedElement[]; stats: OverrideStats } {
  const dedupOverrides = overrides.filter(isDedupOverride);
  const stats: OverrideStats = { applied: 0, stale: 0, staleDetails: [] };

  const dedupApplied = new Set<string>();
  for (const override of dedupOverrides) {
    const key = [override.elementA, override.elementB].sort().join("|");
    if (dedupApplied.has(key)) continue;
    dedupApplied.add(key);

    const elA = elements.find(e => e.identifier === override.elementA);
    const elB = elements.find(e => e.identifier === override.elementB);
    if (!elA || !elB) continue;

    const staleA = !checkContentHash(
      override.elementA,
      override.contentHashes?.[override.elementA],
      elA.normalized.contentHash,
    );
    const staleB = !checkContentHash(
      override.elementB,
      override.contentHashes?.[override.elementB],
      elB.normalized.contentHash,
    );

    if (staleA || staleB) {
      stats.stale++;
      const names = [elA.name, elB.name].join(", ");
      stats.staleDetails.push(
        `${override.type}(${names}): content changed since review — override skipped`,
      );
      continue;
    }

    if (override.type === "reject_match") {
      // Remove relatedIdentifier entries between A and B (both directions)
      elA.relatedIdentifiers = elA.relatedIdentifiers.filter(
        ri => ri.identifier !== override.elementB,
      );
      elB.relatedIdentifiers = elB.relatedIdentifiers.filter(
        ri => ri.identifier !== override.elementA,
      );
    } else {
      // add_match: add relatedIdentifier entries with confidence 1.0
      const existsA = elA.relatedIdentifiers.some(ri => ri.identifier === override.elementB);
      const existsB = elB.relatedIdentifiers.some(ri => ri.identifier === override.elementA);
      if (!existsA) {
        elA.relatedIdentifiers.push({ identifier: override.elementB, confidence: 1.0 });
      }
      if (!existsB) {
        elB.relatedIdentifiers.push({ identifier: override.elementA, confidence: 1.0 });
      }
    }
    stats.applied++;
  }

  return { elements, stats };
}

export async function loadOverrides(filePath: string): Promise<Override[]> {
  const file = Bun.file(filePath);
  if (!(await file.exists())) return [];
  const data = await file.json() as OverrideFile;
  if (!data || data.version !== 1) return [];
  return data.overrides || [];
}

export async function writeOverrides(filePath: string, overrides: Override[]): Promise<void> {
  const data: OverrideFile = { version: 1, overrides };
  await Bun.write(filePath, JSON.stringify(data, null, 2) + "\n");
}
