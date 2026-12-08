import { existsSync } from "node:fs";
import { join } from "node:path";

/**
 * Ad-hoc human decisions on machine merges (ADR-0021).
 *
 * `work-merges.json` is the binding curation file (ADR-0020): curated
 * `merges` seed the clustering directly and `separate` vetoes every machine
 * pair. This module is the write side for the review CLI — the read side for
 * the pipeline lives in `normalize-works.ts`.
 */

export interface WorkMergeDecisionEntry {
  ids: string[];
  names?: string[];
  languageCode: "de" | "en";
  /** The reviewed match strength, carried into the work's `mergeConfidence`. */
  confidence?: number;
  method?: string;
  reason?: string;
  decidedBy?: string;
}

interface WorkMergesFileShape {
  merges?: WorkMergeDecisionEntry[];
  separate?: WorkMergeDecisionEntry[];
  variants?: unknown[];
  [key: string]: unknown;
}

/**
 * The committed decision file, resolved from the repository root with the
 * working directory as a fallback — same rule as `review-overrides.ts`: the
 * committed file is the source of truth, a storage copy must never shadow a
 * fresh review. `WORK_MERGES_PATH` overrides both (tests, CLI flag).
 */
export function workMergesPath(): string {
  const fromEnv = process.env.WORK_MERGES_PATH;
  if (fromEnv) return fromEnv;
  const modulePath = join(import.meta.dir, "..", "..", "work-merges.json");
  if (existsSync(modulePath)) return modulePath;
  return join(process.cwd(), "work-merges.json");
}

function normalizedIds(ids: string[]): string[] {
  return [...new Set(ids)].sort();
}

async function readWorkMerges(filePath: string): Promise<WorkMergesFileShape> {
  const file = Bun.file(filePath);
  if (!(await file.exists())) {
    throw new Error(`work-merges.json not found at ${filePath}`);
  }
  return (await file.json()) as WorkMergesFileShape;
}

async function writeWorkMerges(
  filePath: string,
  data: WorkMergesFileShape
): Promise<void> {
  // Read-modify-write over the parsed object keeps every other top-level
  // key (`note`, `reviewedAt`, `variants`, …) byte-compatible.
  await Bun.write(filePath, JSON.stringify(data, null, 2) + "\n");
}

export interface AppendResult {
  status: "appended" | "covered";
  /** The existing entry that already covers the decision, when covered. */
  existing?: WorkMergeDecisionEntry;
}

/**
 * Promotes a machine merge into a curated one: the group becomes binding at
 * assembly time and the work leaves the review queue.
 *
 * "Covered" means an existing curated group already contains every id — the
 * decision cannot add anything and is skipped instead of duplicated.
 */
export async function appendCuratedMerge(
  filePath: string,
  entry: WorkMergeDecisionEntry
): Promise<AppendResult> {
  const data = await readWorkMerges(filePath);
  const ids = normalizedIds(entry.ids);
  const merges = data.merges ?? [];
  const covering = merges.find(
    (m) => ids.length > 0 && ids.every((id) => (m.ids ?? []).includes(id))
  );
  if (covering) return { status: "covered", existing: covering };
  // A partial overlap with an existing group usually means this entry
  // supersedes it (a reviewed pair that grew into a group) — the stale
  // group must then be removed, otherwise the groups are not disjoint and
  // the works stage cannot build a clean unit per group.
  for (const m of merges) {
    const shared = ids.filter((id) => (m.ids ?? []).includes(id));
    if (shared.length > 0 && shared.length < ids.length) {
      console.warn(
        `Warning: this group partially overlaps the existing group ${JSON.stringify(
          m.names ?? m.ids
        )} (${shared.length} shared id(s)). Remove the old entry so the groups stay disjoint.`
      );
    }
  }
  merges.push({ ...entry, ids });
  data.merges = merges;
  await writeWorkMerges(filePath, data);
  return { status: "appended" };
}

/**
 * Records a reviewed separation. Existing entries count as covering when both
 * ids of the new pair sit inside them — `loadSeparatePairs` expands every
 * multi-id entry into pairs, so the veto is already effective.
 */
export async function appendSeparate(
  filePath: string,
  entry: WorkMergeDecisionEntry
): Promise<AppendResult> {
  const data = await readWorkMerges(filePath);
  const pair = normalizedIds(entry.ids);
  if (pair.length < 2) {
    throw new Error("A separate decision needs two element ids.");
  }
  const separate = data.separate ?? [];
  const covering = separate.find((s) =>
    pair.every((id) => (s.ids ?? []).includes(id))
  );
  if (covering) return { status: "covered", existing: covering };
  separate.push({ ...entry, ids: pair });
  data.separate = separate;
  await writeWorkMerges(filePath, data);
  return { status: "appended" };
}

/** A work is confirmed when one curated group holds all of its members. */
export function isCuratedGroupCovering(
  memberIds: string[],
  groups: { ids: string[] }[]
): boolean {
  return groups.some(
    (g) => (g.ids ?? []).length > 0 && memberIds.every((id) => g.ids.includes(id))
  );
}

export interface PendingMergeWork {
  workId: string;
  name: string;
  languageCode: string;
  memberIds: string[];
  mergeConfidence: number | null;
}

/**
 * The review queue: merged works held together only by machine verdicts,
 * weakest confidence first. A work that spans two curated groups (the machine
 * chained members across two review decisions) is pending too — merging
 * across a human boundary deserves a human look.
 */
export function pendingMergeWorks(
  works: {
    id: string;
    name: string;
    languageCode: string;
    memberIds: string[];
    mergeConfidence: number | null;
  }[],
  curatedGroups: { ids: string[] }[]
): PendingMergeWork[] {
  return works
    .filter((work) => work.memberIds.length > 1)
    .filter((work) => !isCuratedGroupCovering(work.memberIds, curatedGroups))
    .sort((a, b) => (a.mergeConfidence ?? 1) - (b.mergeConfidence ?? 1))
    .map((work) => ({
      workId: work.id,
      name: work.name,
      languageCode: work.languageCode,
      memberIds: work.memberIds,
      mergeConfidence: work.mergeConfidence,
    }));
}
