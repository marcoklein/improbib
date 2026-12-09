/**
 * Player count provenance: where does a work's range come from?
 *
 * The sources name a player count in two very different ways. The improwiki
 * infobox states it as a structured field ("Anzahl Spieler: 4 bis 6") that
 * the scraper parses deterministically into `playerCountMin`/`playerCountMax`
 * — that is a measurement the page makes, so it publishes as `stated`. The
 * extraction model reads the page body into `practical.groupSize`, which is
 * sometimes a stated sentence and often a guess; without an evidence grammar
 * the honest label is `inferred`.
 *
 * A `stated` range beats an `inferred` one whenever any member carries one,
 * the canonical member's range is preferred, and a range that fails the basic
 * plausibility checks (integer, at least one player, max at least min) is
 * dropped rather than repaired. False negatives are acceptable — the work
 * publishes `null` — false positives are not.
 *
 * Design: mirrors `duration-evidence.ts`, one provenance per work.
 */
export type PlayerCountSource = "stated" | "inferred";

export interface PlayerCountProvenance {
  /**
   * Smallest group the work is stated or extracted to work with. Present
   * whenever the provenance exists; only `max` may be null ("ab 2 Spielern").
   */
  min: number | null;
  /** Largest group; `null` when only a lower bound exists. */
  max: number | null;
  source: PlayerCountSource;
}

interface PlayerCountLike {
  playerCountMin?: unknown;
  playerCountMax?: unknown;
}

function validBound(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    return undefined;
  }
  return value;
}

/**
 * The infobox range of one member. The scraper writes both bounds together,
 * so a range with one unusable bound is not a range at all.
 */
export function statedRange(
  element: PlayerCountLike
): { min: number; max: number } | undefined {
  const min = validBound(element.playerCountMin);
  const max = validBound(element.playerCountMax);
  if (min === undefined || max === undefined || max < min) return undefined;
  return { min, max };
}

/**
 * The canonical member's extracted group size, with the same plausibility
 * rules. `undefined` when the extraction names nothing usable; unlike the
 * infobox range, a lone lower bound is a valid result.
 */
export function extractedRange(groupSize: {
  min?: unknown;
  max?: unknown;
}): { min: number | null; max: number | null } | undefined {
  const min = validBound(groupSize.min);
  const max = validBound(groupSize.max);
  if (min === undefined && max === undefined) return undefined;
  if (min !== undefined && max !== undefined && max < min) return undefined;
  return { min: min ?? null, max: max ?? null };
}

/**
 * The one player range a work publishes, or `null` when neither a member's
 * infobox nor the canonical extraction names one.
 *
 * `statedRanges` are the members' infobox ranges, canonical member first.
 * `groupSize` is the canonical member's extracted group size — for a merged
 * work that is the merged unit's extraction, so the work and its members
 * cannot disagree.
 */
export function derivePlayerCount(input: {
  statedRanges: ({ min: number; max: number } | undefined)[];
  groupSize: { min?: unknown; max?: unknown };
}): PlayerCountProvenance | null {
  const stated = input.statedRanges.find((range) => range !== undefined);
  if (stated) {
    return { min: stated.min, max: stated.max, source: "stated" };
  }
  const extracted = extractedRange(input.groupSize);
  if (extracted) {
    return { ...extracted, source: "inferred" };
  }
  return null;
}
