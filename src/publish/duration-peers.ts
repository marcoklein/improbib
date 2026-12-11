/**
 * Peer durations: the deterministic base layer of the duration cascade
 * (ADR-0023). A work the source never timed gets its span from similar
 * works that carry one — same kind, neighbourhood over skills, mechanics,
 * step count and level.
 *
 * Why peers and not a step-count anchor: the gold audit against the nine
 * stated durations killed the anchor as a judge (2/9 within ±30 %) while
 * peer spans carried five of nine. The anchor systematically misreads
 * rounds ("one round per person"), discovery games and slow-motion pieces;
 * peers inherit the practice spread of the neighbourhood instead. A peer
 * span is honest about that spread: the published value is the median,
 * the quartiles stay for the review queue, never the artifact.
 *
 * No LLM, no network, no state: the same rows always yield the same
 * estimates, so the queue can rank on them and assembly can publish them.
 */

export interface PeerRow {
  workId: string;
  name: string;
  /** Normalized kind of the canonical member; non-playable kinds never estimate. */
  kind: string;
  translationId: string | null;
  skills: string[];
  /** Lower-cased word tokens of the work's mechanics names, ≥ 3 letters. */
  mechanicsTokens: string[];
  stepsCount: number;
  difficulty: string | null;
  /** Canonical member's usage — consumed by the review queue, not the estimate. */
  usage: string[];
  /** The work's own duration: `null` when no member names one. */
  durationMinutes: number | null;
}

export interface PeerDuration {
  /** Median of the neighbours' durations — the value a publisher may show as ⌁ inferred. */
  minutes: number;
  /** First quartile of the neighbours — queue display, never published. */
  min: number;
  /** Third quartile of the neighbours — queue display, never published. */
  max: number;
  neighborCount: number;
  /** The three closest neighbours, for the human to see the reasoning. */
  neighbors: { workId: string; name: string; minutes: number }[];
}

export const PLAYABLE_PEER_KINDS = new Set(["exercise", "game", "format"]);
export const NEIGHBOUR_COUNT = 10;
/** Below this the neighbourhood is too thin to publish — the queue takes over. */
export const MIN_NEIGHBOURS_PUBLISH = 3;

const jaccard = (a: string[], b: string[]): number => {
  const setA = new Set(a);
  const setB = new Set(b);
  let intersection = 0;
  for (const value of setA) if (setB.has(value)) intersection++;
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
};

const stepBucket = (steps: number): number =>
  steps <= 4 ? 0 : steps <= 6 ? 1 : steps <= 8 ? 2 : 3;

const distance = (a: PeerRow, b: PeerRow): number =>
  1 - jaccard(a.skills, b.skills)
  + 0.6 * (1 - jaccard(a.mechanicsTokens, b.mechanicsTokens))
  + 0.3 * Math.abs(stepBucket(a.stepsCount) - stepBucket(b.stepsCount))
  + (a.difficulty === b.difficulty ? 0 : 0.2);

const quantile = (values: number[], p: number): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const index = (sorted.length - 1) * p;
  const low = Math.floor(index);
  const high = Math.ceil(index);
  return sorted[low] + (sorted[high] - sorted[low]) * (index - low);
};

/** A translation twin must never vouch for its own family. */
const sameFamily = (a: PeerRow, b: PeerRow): boolean =>
  a.workId === b.workId
  || (a.translationId !== null && a.translationId === b.translationId)
  || a.name === b.name;

/**
 * Estimates durations for every playable, step-bearing work whose own
 * duration is `null`. The pool is every labelled work of the same kind;
 * translation families are excluded from their own prediction so a
 * measurement stays a measurement (group leakage, see the benchmark).
 */
export function estimatePeerDurations(
  rows: PeerRow[],
): Map<string, PeerDuration> {
  const pool = rows.filter(
    (row) =>
      PLAYABLE_PEER_KINDS.has(row.kind)
      && row.stepsCount > 0
      && row.durationMinutes != null,
  );

  const estimates = new Map<string, PeerDuration>();
  for (const target of rows) {
    if (target.durationMinutes != null) continue;
    if (!PLAYABLE_PEER_KINDS.has(target.kind) || target.stepsCount === 0) continue;

    const neighbours = pool
      .filter((candidate) => candidate.kind === target.kind)
      .filter((candidate) => !sameFamily(target, candidate))
      .map((candidate) => ({ candidate, d: distance(target, candidate) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, NEIGHBOUR_COUNT)
      .map((entry) => entry.candidate);
    if (neighbours.length === 0) continue;

    const durations = neighbours.map((n) => n.durationMinutes as number);
    estimates.set(target.workId, {
      minutes: Math.round(quantile(durations, 0.5)),
      min: Math.round(quantile(durations, 0.25)),
      max: Math.round(quantile(durations, 0.75)),
      neighborCount: neighbours.length,
      neighbors: neighbours.slice(0, 3).map((n) => ({
        workId: n.workId,
        name: n.name,
        minutes: n.durationMinutes as number,
      })),
    });
  }
  return estimates;
}
