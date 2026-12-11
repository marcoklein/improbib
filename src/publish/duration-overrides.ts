import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Human duration verdicts, stored in `duration-overrides.json` (repo root)
 * and applied at assembly time — the same binding discipline as the merge
 * review (ADR-0020) and with the same staleness rule as the dedup
 * overrides: a verdict is content-hash bound, and when the page changed
 * since the review the verdict is skipped and reported instead of
 * silently correcting a work it was never made about.
 *
 * The duration cascade (ADR-0023), applied per work:
 *
 *   1. stated wins — a duration the source names is never touched.
 *   2. `correct`   — the human span binds; published as the span's
 *                    midpoint, honestly labelled `inferred` (a human
 *                    estimate is not a source statement).
 *   3. `confirm`   — the human approves the presented peer span; same
 *                    effect as `correct`, the verdict only records intent.
 *   4. `open`      — the duration belongs to the evening, not the work
 *                    (jam nights, touring longforms); nothing is published
 *                    unless the source states one.
 *   5. otherwise   — the peer estimate, published as `inferred`.
 */

export type DurationVerdict = "confirm" | "correct" | "open";

export interface DurationOverride {
  workId: string;
  verdict: DurationVerdict;
  /** The binding span; required for `correct` and `confirm`. */
  span?: [number, number];
  /** The canonical member's `normalized.contentHash` at review time. */
  contentHash?: string;
  note?: string;
  at: string;
}

interface DurationOverrideFile {
  version: 1;
  verdicts: DurationOverride[];
}

export interface DurationProvenance {
  minutes: number;
  source: "stated" | "inferred";
}

export interface DurationOverrideStats {
  applied: number;
  stale: number;
  staleDetails: string[];
}

/**
 * Resolved from the repository root with the process working directory as
 * a fallback — the server chdirs into its storage path, where no copy
 * exists (see `reviewOverridesPath` for the incident this prevents).
 */
export function durationOverridesPath(): string {
  const modulePath = join(import.meta.dir, "..", "..", "duration-overrides.json");
  if (existsSync(modulePath)) return modulePath;
  return join(process.cwd(), "duration-overrides.json");
}

export function loadDurationOverridesSync(
  filePath = durationOverridesPath(),
): DurationOverride[] {
  if (!existsSync(filePath)) return [];
  const file = JSON.parse(readFileSync(filePath, "utf8")) as DurationOverrideFile;
  if (!file || file.version !== 1) return [];
  return file.verdicts ?? [];
}

export async function writeDurationOverrides(
  filePath: string,
  overrides: DurationOverride[],
): Promise<void> {
  const data: DurationOverrideFile = { version: 1, verdicts: overrides };
  await Bun.write(filePath, JSON.stringify(data, null, 2) + "\n");
}

const spanMidpoint = (span: [number, number]): number =>
  Math.round((span[0] + span[1]) / 2);

/**
 * Decides the one published duration per work. `fitDurations` are the
 * evidence-backed durations (`stated`/`inferred` or `null`),
 * `peerCandidates` the publishable peer estimates (already filtered to a
 * dense neighbourhood), `contentHashes` the staleness anchors.
 */
export function decideDurations(input: {
  overrides: DurationOverride[];
  fitDurations: Map<string, DurationProvenance | null>;
  peerCandidates: Map<string, { minutes: number }>;
  contentHashes: Map<string, string | undefined>;
}): {
  published: Map<string, DurationProvenance | null>;
  stats: DurationOverrideStats;
} {
  const stats: DurationOverrideStats = { applied: 0, stale: 0, staleDetails: [] };
  const overrideByWork = new Map<string, DurationOverride>();
  for (const override of input.overrides) {
    overrideByWork.set(override.workId, override);
  }

  const published = new Map<string, DurationProvenance | null>();
  for (const [workId, fit] of input.fitDurations) {
    // 1. Quelle gewinnt immer — no verdict touches a stated duration.
    if (fit?.source === "stated") {
      published.set(workId, fit);
      continue;
    }

    const override = overrideByWork.get(workId);
    if (override) {
      const currentHash = input.contentHashes.get(workId);
      const stale =
        override.contentHash !== undefined
        && currentHash !== undefined
        && override.contentHash !== currentHash;
      if (stale) {
        stats.stale++;
        stats.staleDetails.push(
          `${override.verdict}(${workId}): content changed since review — verdict skipped`,
        );
      } else if (override.verdict === "open") {
        stats.applied++;
        published.set(workId, null);
        continue;
      } else if (override.span) {
        stats.applied++;
        published.set(workId, {
          minutes: spanMidpoint(override.span),
          source: "inferred",
        });
        continue;
      }
    }

    // 5. The evidence duration where one exists, the peer estimate for
    //    the rest. An extraction-grounded `inferred` outranks the
    //    neighbourhood — it read the page, the peers only resemble it.
    const peer = input.peerCandidates.get(workId);
    published.set(
      workId,
      fit ?? (peer ? { minutes: peer.minutes, source: "inferred" } : null),
    );
  }
  return { published, stats };
}
