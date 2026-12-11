import path from "path";
import {
  loadOverrides,
  reviewOverridesPath,
  writeOverrides,
} from "./normalize/review-overrides";
import type { Override } from "./normalize/review-overrides";
import { loadWorkMergeGroups, loadSeparatePairs } from "./normalize/normalize-works";
import {
  appendCuratedMerge,
  appendSeparate,
  pendingMergeWorks,
  workMergesPath,
} from "./normalize/work-merge-decisions";
import {
  PLAYABLE_PEER_KINDS,
  estimatePeerDurations,
  MIN_NEIGHBOURS_PUBLISH,
  type PeerDuration,
  type PeerRow,
} from "./publish/duration-peers";
import {
  durationOverridesPath,
  loadDurationOverridesSync,
  writeDurationOverrides,
  type DurationVerdict,
} from "./publish/duration-overrides";

function printUsage(): never {
  console.log("Usage: bun run src/review.ts <mode> [options]");
  console.log();
  console.log("Modes:");
  console.log("  --clusters             List merged works sorted by weakest merge confidence");
  console.log("  --pending              List machine-only merged works (the review queue)");
  console.log("  --confirm <work>       Promote a machine merge into a curated merge");
  console.log("                         (work id or name; options: --reason \"...\" --confidence 0.95)");
  console.log("  --separate <a> <b>     Veto a pair as two different works");
  console.log("                         (element ids or names; option: --reason \"...\")");
  console.log("  --hubs                 Show top mechanic/skill/tag hubs by element count");
  console.log("  --element <id|name>    Show full details for an element (by ID or name substring)");
  console.log("  --random <N>           Show N random works with content");
  console.log("  --reject <a> <b>       Reject a machine merge pair (element IDs)");
  console.log("  --add-match <a> <b>    Force a merge pair (element IDs)");
  console.log("  --add-variation <child> <parent>  Link a child page as a variation of a parent");
  console.log("  --durations            Duration queue: works without a duration, ranked by yield");
  console.log("                         (① stage formats: open or span? ② wide peer spans ③ thin neighbourhoods)");
  console.log("  --set-duration <work> <min> <max>  Bind a human duration span in minutes");
  console.log("  --confirm-duration <work>         Confirm the peer span exactly as presented");
  console.log("  --open-duration <work>             Mark the duration as evening-bound — none is published");
  console.log();
  console.log("Options:");
  console.log("  --artifact-path <path>   Artifact path (default: output/improbib.json)");
  console.log("  --overrides-path <path>  Override file path (default: review-overrides.json)");
  console.log("  --limit <N>              Max items to show in --clusters/--pending/--hubs (default: 30)");
  console.log();
  console.log("Merge overrides apply at assembly time: run `bun run assemble` after adding one.");
  console.log("Curated merges and separations bind (ADR-0020): commit and push work-merges.json");
  console.log("so the nightly chain respects them.");
  console.log("Duration verdicts bind the same way (ADR-0023): commit duration-overrides.json.");
  process.exit(1);
}

// ── Artifact shapes (only what this tool reads) ──

interface ArtifactPractical {
  difficulty?: string;
  typicalDurationMinutes?: number;
  durationSource?: "stated" | "inferred";
  energyLevel?: string;
  groupSize?: { min?: number; max?: number };
  usage?: string[];
  requires?: string;
}

interface ArtifactElement {
  identifier: string;
  name: string;
  url: string;
  sourceName: string;
  languageCode: "de" | "en";
  licenseName?: string;
  licenseUrl?: string;
  authors?: string[];
  tagIds?: string[];
  tags?: string[];
  playerCountMin?: number;
  playerCountMax?: number;
  normalized?: {
    summary?: string;
    description?: string;
    howToPlay?: { steps: unknown[] } | null;
    mechanics?: string[];
    skills?: string[];
    tips?: unknown[];
    practical?: ArtifactPractical;
    referencedElements?: { name: string }[];
    kind?: string;
    roles?: { id: string; confidence: string }[];
    contentHash?: string;
  };
}

interface ArtifactWork {
  id: string;
  languageCode: "de" | "en";
  canonicalElementId: string;
  memberIds: string[];
  name: string;
  translationId: string | null;
  parentWorkId: string | null;
  parentConfidence: number | null;
  mergeConfidence: number | null;
  durationMinutes: number | null;
  durationSource: "stated" | "inferred" | null;
  sources: { sourceName: string; url: string; identifier: string }[];
  variations: { name: string; kind: string }[];
}

interface ArtifactFile {
  elements: ArtifactElement[];
  works: ArtifactWork[];
  skills: { id: string; de: string; en: string }[];
  meta: {
    tagVocabulary?: Record<string, { de: string; en: string; axis: string }>;
  };
}

interface ReviewData {
  artifact: ArtifactFile;
  elements: ArtifactElement[];
  elementById: Map<string, ArtifactElement>;
  works: ArtifactWork[];
  workById: Map<string, ArtifactWork>;
  workByMember: Map<string, ArtifactWork>;
  skillById: Map<string, { de: string; en: string }>;
}

async function loadArtifact(artifactPath: string): Promise<ReviewData> {
  const file = Bun.file(artifactPath);
  if (!(await file.exists())) {
    console.error(`Artifact not found at ${artifactPath}. Run the pipeline first:`);
    console.error(`  bun run assemble`);
    console.error();
    console.error(`For production data, download the artifact first:`);
    console.error(`  curl -O https://improbib.host.impromat.app/improbib.json`);
    process.exit(1);
  }
  const artifact = await file.json() as ArtifactFile;

  const elementById = new Map<string, ArtifactElement>();
  for (const element of artifact.elements ?? []) {
    elementById.set(element.identifier, element);
  }

  const works = artifact.works ?? [];
  const workById = new Map<string, ArtifactWork>();
  const workByMember = new Map<string, ArtifactWork>();
  for (const work of works) {
    workById.set(work.id, work);
    for (const memberId of work.memberIds) {
      workByMember.set(memberId, work);
    }
  }

  const skillById = new Map<string, { de: string; en: string }>();
  for (const skill of artifact.skills ?? []) {
    skillById.set(skill.id, { de: skill.de, en: skill.en });
  }

  return {
    artifact,
    elements: artifact.elements ?? [],
    elementById,
    works,
    workById,
    workByMember,
    skillById,
  };
}

// ── helpers ──

function tagLabel(data: ReviewData, tagId: string, languageCode: string): string {
  const entry = data.artifact.meta.tagVocabulary?.[tagId];
  if (!entry) return tagId;
  return languageCode === "de" ? entry.de || entry.en : entry.en || entry.de;
}

function skillLabel(data: ReviewData, skillId: string, languageCode: string): string {
  const entry = data.skillById.get(skillId);
  if (!entry) return skillId;
  return languageCode === "de" ? entry.de : entry.en;
}

function findElement(data: ReviewData, query: string): ArtifactElement | null {
  const byId = data.elementById.get(query);
  if (byId) return byId;

  const lower = query.toLowerCase();
  for (const element of data.elements) {
    if (element.name.toLowerCase().includes(lower)) return element;
  }
  return null;
}

/**
 * Strict element resolution for decisions: an id, or an exact unique name.
 * A name shared by several elements lists them with ids instead of guessing —
 * a review decision on the wrong page is worse than a retyping.
 */
function resolveElementRef(data: ReviewData, query: string): ArtifactElement | null {
  const byId = data.elementById.get(query);
  if (byId) return byId;

  const lower = query.toLowerCase();
  const exact = data.elements.filter((e) => e.name.toLowerCase() === lower);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    console.error(`"${query}" matches ${exact.length} elements:`);
    for (const e of exact) {
      console.error(`  ${e.identifier}  ${e.name} (${e.sourceName} ${e.languageCode})`);
    }
    return null;
  }
  console.error(`Element not found (id or exact name): "${query}"`);
  return null;
}

/** Work resolution for --confirm: id, exact name, or a unique substring. */
function findWork(data: ReviewData, query: string): ArtifactWork | null {
  const byId = data.workById.get(query);
  if (byId) return byId;

  const lower = query.toLowerCase();
  const exact = data.works.filter((w) => w.name.toLowerCase() === lower);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) {
    console.error(`"${query}" matches ${exact.length} works:`);
    for (const w of exact) console.error(`  ${w.id}  ${w.name} [${w.languageCode}]`);
    return null;
  }
  if (exact.length === 0) {
    const substr = data.works.filter((w) => w.name.toLowerCase().includes(lower));
    if (substr.length === 1) return substr[0];
    if (substr.length > 1) {
      console.error(`"${query}" is ambiguous (${substr.length} works):`);
      for (const w of substr) console.error(`  ${w.id}  ${w.name} [${w.languageCode}]`);
      return null;
    }
  }
  return null;
}

/** Reads `--flag value words...` up to the next flag. */
function flagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  const parts: string[] = [];
  for (let i = idx + 1; i < args.length && !args[i].startsWith("--"); i++) {
    parts.push(args[i]);
  }
  return parts.length > 0 ? parts.join(" ") : undefined;
}

function truncate(s: string, len: number): string {
  if (s.length <= len) return s;
  return s.slice(0, len - 3) + "...";
}

function formatConf(conf: number | null | undefined): string {
  if (conf === null || conf === undefined) return "  --  ";
  const pct = Math.round(conf * 100);
  const bar = pct >= 90 ? "███" : pct >= 75 ? "██░" : pct >= 65 ? "█░░" : "░░░";
  return `${bar} ${pct}%`;
}

// ── --clusters ──

function showClusters(data: ReviewData, limit: number) {
  const merged = data.works
    .filter((work) => work.memberIds.length > 1)
    .sort((a, b) => (a.mergeConfidence ?? 1) - (b.mergeConfidence ?? 1));

  console.log(`=== Merged Works (sorted by weakest merge confidence) ===`);
  console.log(`${merged.length} of ${data.works.length} works have more than one member\n`);

  const shown = merged.slice(0, limit);
  for (const work of shown) {
    const sigil =
      (work.mergeConfidence ?? 1) >= 0.95
        ? "✓"
        : (work.mergeConfidence ?? 1) >= 0.85
          ? "~"
          : "⚠";
    console.log(
      `${sigil} ${work.name} [${work.languageCode}]  merge: ${formatConf(work.mergeConfidence)}`
    );
    for (const memberId of work.memberIds) {
      const element = data.elementById.get(memberId);
      const name = element?.name ?? memberId;
      const source = element?.sourceName ?? "?";
      console.log(`    ${name} (${source} ${element?.languageCode ?? "?"})`);
    }
    if (work.translationId) {
      const partner = data.works.find(
        (other) =>
          other.id !== work.id &&
          other.translationId === work.translationId
      );
      if (partner) {
        console.log(`    ⇄ translation: ${partner.name} [${partner.languageCode}]`);
      }
    }
    console.log();
  }

  const bins: Record<string, number> = {
    "below 0.85 (review)": 0,
    "0.85–0.94": 0,
    "0.95–1.00": 0,
    "no confidence published": 0,
  };
  for (const work of merged) {
    const conf = work.mergeConfidence;
    if (conf === null || conf === undefined) bins["no confidence published"]++;
    else if (conf >= 0.95) bins["0.95–1.00"]++;
    else if (conf >= 0.85) bins["0.85–0.94"]++;
    else bins["below 0.85 (review)"]++;
  }
  console.log(`Merge confidence distribution:`);
  for (const [range, count] of Object.entries(bins)) {
    console.log(`  ${range}: ${count}`);
  }
}

// ── --pending ──

async function showPending(data: ReviewData, limit: number) {
  const groups = await loadWorkMergeGroups();
  const pending = pendingMergeWorks(data.works, groups);
  const totalMerged = data.works.filter((w) => w.memberIds.length > 1).length;

  console.log(`=== Pending Merge Confirmations ===`);
  console.log(
    `${pending.length} of ${totalMerged} merged works are machine-only — no curated entry yet\n`
  );

  for (const p of pending.slice(0, limit)) {
    const work = data.workById.get(p.workId)!;
    const conf = p.mergeConfidence ?? 1;
    const sigil = conf >= 0.95 ? "✓" : conf >= 0.85 ? "~" : "⚠";
    console.log(`${sigil} ${formatConf(p.mergeConfidence)}  ${work.name} [${work.languageCode}]`);
    for (const memberId of work.memberIds) {
      const element = data.elementById.get(memberId);
      console.log(
        `    ${element?.name ?? memberId} (${element?.sourceName ?? "?"} ${element?.languageCode ?? "?"})`
      );
    }
    const canonical = data.elementById.get(work.canonicalElementId);
    if (canonical?.normalized?.summary) {
      console.log(`    ${truncate(canonical.normalized.summary, 160)}`);
    }
    console.log(`    confirm:  bun run src/review.ts --confirm ${work.id}`);
    const [a, b] = [work.memberIds[0], work.memberIds[1]];
    console.log(`    separate: bun run src/review.ts --separate ${a} ${b}`);
    console.log();
  }

  if (pending.length > limit) {
    console.log(`... and ${pending.length - limit} more (--limit ${pending.length})\n`);
  }
  console.log(`Decisions bind (ADR-0020): they write work-merges.json, then commit + push.`);
}

// ── --hubs ──

function showHubs(data: ReviewData, limit: number) {
  interface Hub {
    type: "mechanic" | "skill" | "tag";
    key: string;
    label: string;
    count: number;
    samples: string[];
  }

  const byKey = new Map<string, Hub>();
  const touch = (
    type: Hub["type"],
    key: string,
    label: string,
    element: ArtifactElement
  ) => {
    const hub = byKey.get(`${type}:${key}`) ?? {
      type,
      key,
      label,
      count: 0,
      samples: [] as string[],
    };
    hub.count++;
    if (hub.samples.length < 5) hub.samples.push(element.name);
    byKey.set(`${type}:${key}`, hub);
  };

  for (const element of data.elements) {
    for (const mechanic of element.normalized?.mechanics ?? []) {
      touch("mechanic", mechanic, mechanic, element);
    }
    for (const skillId of element.normalized?.skills ?? []) {
      touch(
        "skill",
        skillId,
        skillLabel(data, skillId, element.languageCode),
        element
      );
    }
    for (const tagId of element.tagIds ?? []) {
      touch("tag", tagId, tagLabel(data, tagId, element.languageCode), element);
    }
  }

  const hubs = [...byKey.values()].sort((a, b) => b.count - a.count);
  console.log(`=== Top Hubs by Element Count ===`);
  console.log(`${hubs.length} distinct mechanics/skills/tags\n`);

  for (const hub of hubs.slice(0, limit)) {
    console.log(
      `${hub.type.padEnd(9)} ${truncate(hub.label, 34).padEnd(36)} count: ${hub.count}`
    );
    console.log(
      `           samples: ${hub.samples.map((s) => truncate(s, 40)).join(", ")}`
    );
  }
}

// ── --element ──

function showElement(data: ReviewData, query: string) {
  const element = findElement(data, query);
  if (!element) {
    console.error(`Element not found: "${query}"`);
    process.exit(1);
  }

  const normalized = element.normalized;
  const work = data.workByMember.get(element.identifier);

  console.log(`=== Element: ${element.name} ===`);
  console.log(`ID:       ${element.identifier}`);
  console.log(`Source:   ${element.sourceName} ${element.languageCode}`);
  console.log(`URL:      ${element.url}`);
  if (element.licenseName) console.log(`License:  ${element.licenseName}`);
  if (element.authors && element.authors.length > 0) {
    console.log(`Authors:  ${element.authors.join(", ")}`);
  }
  if (normalized?.kind) console.log(`Kind:     ${normalized.kind}`);
  if (normalized?.roles && normalized.roles.length > 0) {
    console.log(
      `Roles:    ${normalized.roles.map((role) => `${role.id} (${role.confidence})`).join(", ")}`
    );
  }
  if (
    element.playerCountMin !== undefined ||
    element.playerCountMax !== undefined
  ) {
    console.log(`Players:  ${element.playerCountMin ?? "?"}–${element.playerCountMax ?? "?"}`);
  }

  const practical = normalized?.practical;
  if (practical) {
    if (practical.difficulty) console.log(`Level:    ${practical.difficulty}`);
    if (practical.typicalDurationMinutes !== undefined) {
      console.log(
        `Duration: ${practical.typicalDurationMinutes} min (${practical.durationSource ?? "?"})`
      );
    }
    if (practical.energyLevel) console.log(`Energy:   ${practical.energyLevel}`);
    if (practical.usage && practical.usage.length > 0) {
      console.log(`Usage:    ${practical.usage.join(", ")}`);
    }
    if (practical.requires) {
      console.log(`Requires: ${truncate(practical.requires, 90)}`);
    }
  }

  const tags = (element.tagIds ?? []).map((tagId) =>
    tagLabel(data, tagId, element.languageCode)
  );
  if (tags.length > 0) console.log(`Tags:     ${tags.join(", ")}`);

  console.log();

  // Work context
  if (work) {
    console.log(`Work:     ${work.id}`);
    if (work.memberIds.length > 1) {
      console.log(`Members:  ${work.memberIds.length} (merge: ${formatConf(work.mergeConfidence)})`);
    }
    if (work.translationId) {
      const partners = data.works.filter(
        (other) => other.id !== work.id && other.translationId === work.translationId
      );
      for (const partner of partners) {
        console.log(`⇄ translation: ${partner.name} [${partner.languageCode}]`);
      }
    }
    if (work.parentWorkId) {
      const parent = data.workById.get(work.parentWorkId);
      console.log(`Variant of: ${parent?.name ?? work.parentWorkId}`);
    }
    const children = data.works.filter((other) => other.parentWorkId === work.id);
    if (children.length > 0) {
      console.log(
        `Variants: ${children.map((child) => child.name).join(", ")}`
      );
    }
    console.log();
  }

  if (normalized?.summary) console.log(`${truncate(normalized.summary, 400)}\n`);
  if (normalized?.description) {
    console.log(truncate(normalized.description, 500));
    console.log();
  }
  if (normalized?.howToPlay) {
    console.log(`How to play: ${normalized.howToPlay.steps.length} steps`);
  }
  if (normalized?.tips && normalized.tips.length > 0) {
    console.log(`Tips: ${normalized.tips.length}`);
  }

  const mechanics = normalized?.mechanics ?? [];
  if (mechanics.length > 0) {
    console.log(`\nMechanics (${mechanics.length}):`);
    for (const mechanic of mechanics) console.log(`  → ${mechanic}`);
  }

  const skills = (normalized?.skills ?? []).map((skillId) =>
    skillLabel(data, skillId, element.languageCode)
  );
  if (skills.length > 0) {
    console.log(`\nSkills (${skills.length}): ${skills.join(", ")}`);
  }

  const references = normalized?.referencedElements ?? [];
  if (references.length > 0) {
    console.log(
      `\nReferenced: ${references.map((ref) => ref.name).slice(0, 10).join(", ")}${references.length > 10 ? "..." : ""}`
    );
  }
  console.log();
}

// ── --random ──

function showRandom(data: ReviewData, n: number) {
  if (data.works.length === 0) {
    console.error("No works found in the artifact");
    process.exit(1);
  }

  const shuffled = [...data.works].sort(() => Math.random() - 0.5);
  const picked = shuffled.slice(0, Math.min(n, data.works.length));

  console.log(`=== Random Works (${picked.length} of ${data.works.length}) ===\n`);
  for (const work of picked) {
    const canonical = data.elementById.get(work.canonicalElementId);
    const normalized = canonical?.normalized;
    const mechanics = normalized?.mechanics ?? [];
    const skills = (normalized?.skills ?? []).map((skillId) =>
      skillLabel(data, skillId, work.languageCode)
    );

    console.log(`${work.name} [${work.languageCode}]`);
    console.log(`  ID: ${work.id}`);
    if (work.memberIds.length > 1) {
      console.log(`  Members: ${work.memberIds.length} (merge: ${formatConf(work.mergeConfidence)})`);
    }
    if (normalized?.summary) {
      console.log(`  ${truncate(normalized.summary, 200)}`);
    }
    console.log(
      `  Mechanics (${mechanics.length}): ${mechanics.slice(0, 10).join(", ")}${mechanics.length > 10 ? "..." : ""}`
    );
    console.log(
      `  Skills (${skills.length}): ${skills.slice(0, 10).join(", ")}${skills.length > 10 ? "..." : ""}`
    );
    console.log();
  }
}

// ── Override helpers ──

function overridesPath(): string {
  return process.env.REVIEW_OVERRIDES_PATH || reviewOverridesPath();
}

async function addOverride(override: Override) {
  const op = overridesPath();
  const existing = await loadOverrides(op);

  // Deduplicate
  const key = JSON.stringify(override, Object.keys(override).sort());
  const exists = existing.some((o) => JSON.stringify(o, Object.keys(o).sort()) === key);
  if (exists) {
    console.log(`Override already exists: ${override.type}`);
    process.exit(0);
  }

  existing.push(override);
  await writeOverrides(op, existing);
  console.log(`Added ${override.type} override to ${op}`);
  console.log(`Run the assembly again to apply: bun run assemble`);
}

async function assertElementsExist(data: ReviewData, ids: string[]): Promise<void> {
  for (const id of ids) {
    if (!data.elementById.has(id)) {
      console.error(`Element not found in the artifact: ${id}`);
      process.exit(1);
    }
  }
}

/** What to do after a binding decision was written. */
function printDecisionNextSteps(): void {
  console.log();
  console.log(`Next steps:`);
  console.log(`  local:      bun run assemble   (binds immediately)`);
  console.log(`  production: commit + push work-merges.json — the nightly chain`);
  console.log(`              respects it once deployed (ADR-0020).`);
}

// ── Main ──

// ── --durations: the duration review queue (ADR-0023) ────────────────────
//
// Ranks every playable work without a duration by review yield: stage
// formats first (is the duration even the work's to have?), then wide
// peer spans (the model says "no idea"), then thin neighbourhoods.

interface DurationQueueEntry {
  row: PeerRow;
  estimate: PeerDuration | null;
  rank: 1 | 2 | 3;
  note: string;
}

function peerRowsFromArtifact(data: ReviewData): PeerRow[] {
  const rows: PeerRow[] = [];
  for (const work of data.works) {
    const canonical =
      data.elementById.get(work.canonicalElementId)
      ?? data.elementById.get(work.memberIds[0] ?? "");
    const normalized = canonical?.normalized;
    if (!normalized) continue;
    const mechanicsTokens = [
      ...new Set(
        (normalized.mechanics ?? [])
          .join(" ")
          .toLowerCase()
          .split(/[^\p{L}\p{N}]+/u)
          .filter((token) => token.length >= 3),
      ),
    ];
    rows.push({
      workId: work.id,
      name: work.name,
      kind: normalized.kind ?? "concept",
      translationId: work.translationId ?? null,
      skills: normalized.skills ?? [],
      mechanicsTokens,
      stepsCount: normalized.howToPlay?.steps.length ?? 0,
      difficulty: normalized.practical?.difficulty ?? null,
      usage: normalized.practical?.usage ?? [],
      durationMinutes: work.durationMinutes,
    });
  }
  return rows;
}

/**
 * Works with a binding verdict — unless the page changed since the review,
 * which voids the verdict back into the queue (same rule as assembly).
 */
function decidedWorkIds(data: ReviewData): Set<string> {
  const overrides = loadDurationOverridesSync(durationOverridesPath());
  const contentHashOf = (workId: string): string | undefined => {
    const work = data.workById.get(workId);
    const canonical = work
      ? data.elementById.get(work.canonicalElementId)
        ?? data.elementById.get(work.memberIds[0] ?? "")
      : undefined;
    return canonical?.normalized?.contentHash;
  };
  return new Set(
    overrides
      .filter((override) => {
        const current = contentHashOf(override.workId);
        return !(override.contentHash && current && override.contentHash !== current);
      })
      .map((override) => override.workId),
  );
}

function buildDurationQueue(data: ReviewData): DurationQueueEntry[] {
  const rows = peerRowsFromArtifact(data);
  const estimates = estimatePeerDurations(rows);
  const decided = decidedWorkIds(data);
  const entries: DurationQueueEntry[] = [];

  for (const row of rows) {
    if (row.durationMinutes != null) continue;
    if (decided.has(row.workId)) continue;
    if (!PLAYABLE_PEER_KINDS.has(row.kind) || row.stepsCount === 0) continue;
    const estimate = estimates.get(row.workId) ?? null;

    // ① A stage format (usage only "show") — the duration belongs to the
    // evening, not the work. The first question is whether there should
    // be a number at all.
    if (
      row.kind === "format"
      && row.usage.length > 0
      && !row.usage.includes("rehearsal")
    ) {
      entries.push({ row, estimate, rank: 1, note: "Bühnen-Format — offen oder Zahl?" });
      continue;
    }

    // A span is "wide" when the neighbours genuinely disagree — an
    // absolute width in minutes, not a share of the median: a 5–10′
    // exercise cluster knows a lot, a 30–90′ format cluster knows little.
    const width = estimate ? estimate.max - estimate.min : Number.POSITIVE_INFINITY;
    const relativeWidth = estimate
      ? width / Math.max(estimate.minutes, 1)
      : Number.POSITIVE_INFINITY;
    if (!estimate) {
      entries.push({ row, estimate, rank: 3, note: "keine Nachbarschaft derselben Art" });
    } else if (width > 20 || (width > 10 && relativeWidth > 1)) {
      entries.push({ row, estimate, rank: 2, note: "breite Spanne — die Nachbarn sind sich uneins" });
    } else if (estimate.neighborCount < MIN_NEIGHBOURS_PUBLISH) {
      entries.push({ row, estimate, rank: 3, note: "dünne Nachbarschaft" });
    } else if (estimate.neighborCount < 5) {
      entries.push({ row, estimate, rank: 3, note: "wenige Nachbarn" });
    }
    // A dense, narrow neighbourhood publishes on its own — no verdict needed.
  }

  return entries.sort((a, b) => a.rank - b.rank);
}

function printDurationQueue(data: ReviewData, limit: number): void {
  const rows = peerRowsFromArtifact(data);
  const decided = decidedWorkIds(data);
  const targets = rows.filter(
    (row) =>
      row.durationMinutes == null
      && PLAYABLE_PEER_KINDS.has(row.kind)
      && row.stepsCount > 0,
  );
  const decidedCount = targets.filter((row) => decided.has(row.workId)).length;
  const entries = buildDurationQueue(data);
  const count = (rank: number) => entries.filter((e) => e.rank === rank).length;
  const autoPublish = targets.length - entries.length - decidedCount;
  console.log(
    `Dauer-Katalog: ${targets.length} spielbare Werke ohne Dauer · ${decidedCount} entschieden · ${autoPublish} veröffentlicht die Peer-Schicht von selbst`,
  );
  console.log(
    `Review-Queue: ${entries.length} Urteile (① Bühnen-Formate ${count(1)} · ② breite Spannen ${count(2)} · ③ dünn ${count(3)})`,
  );
  console.log("Bewertet wird gegen das Produktions-Artefakt; Urteile binden via duration-overrides.json.");
  console.log();

  const labels: Record<number, string> = {
    1: "① Bühnen-Format — offen oder Zahl?",
    2: "② breite Peer-Spanne",
    3: "③ dünn / ohne Nachbarschaft",
  };
  let lastRank = 0;
  for (const entry of entries.slice(0, limit)) {
    if (entry.rank !== lastRank) {
      console.log(labels[entry.rank]);
      lastRank = entry.rank;
    }
    const span = entry.estimate
      ? `${entry.estimate.minutes}′ [${entry.estimate.min}–${entry.estimate.max}′] (${entry.estimate.neighborCount})`
      : "— keine Schätzung";
    console.log(`  ${entry.row.name}  [${entry.row.kind}]`);
    console.log(`    id: ${entry.row.workId} · Peers: ${span} · ${entry.note}`);
    if (entry.estimate) {
      const neighbours = entry.estimate.neighbors
        .map((n) => `${n.name} ${n.minutes}′`)
        .join(", ");
      console.log(`    Nachbarn: ${neighbours}`);
    }
    console.log(
      `    offen:   bun run src/review.ts --open-duration "${entry.row.name}"`,
    );
    console.log(
      `    setzen:  bun run src/review.ts --set-duration "${entry.row.name}" <min> <max>`,
    );
  }
  if (entries.length > limit) {
    console.log(`… ${entries.length - limit} weitere (--limit ${entries.length}).`);
  }
}

/**
 * Writes a duration verdict into `duration-overrides.json`, bound to the
 * canonical member's content hash. A stated duration is refused — the
 * source wins, a verdict has nothing to say about it.
 */
async function addDurationVerdict(
  data: ReviewData,
  ref: string,
  verdict: DurationVerdict,
  span?: [number, number],
): Promise<void> {
  const work = findWork(data, ref);
  if (!work) process.exit(1);
  if (work.durationSource === "stated") {
    console.error(
      `"${work.name}" trägt eine stated-Dauer (${work.durationMinutes}′) — Quelle gewinnt immer, kein Urteil nötig.`,
    );
    process.exit(1);
  }
  const canonical =
    data.elementById.get(work.canonicalElementId)
    ?? data.elementById.get(work.memberIds[0] ?? "");
  const contentHash = canonical?.normalized?.contentHash;

  const overrides = loadDurationOverridesSync(durationOverridesPath());
  const kept = overrides.filter((o) => o.workId !== work.id);
  kept.push({
    workId: work.id,
    verdict,
    span,
    contentHash,
    at: new Date().toISOString(),
  });
  await writeDurationOverrides(durationOverridesPath(), kept);

  const effect =
    verdict === "open"
      ? "keine Dauer wird veröffentlicht"
      : `Spanne ${span?.[0]}–${span?.[1]}′ → ca. ${Math.round(((span?.[0] ?? 0) + (span?.[1] ?? 0)) / 2)}′ ⌁ inferred`;
  console.log(`Urteil gebunden: ${work.name} — ${effect}`);
  console.log("Committe duration-overrides.json, damit die nächtliche Kette es respektiert.");
}

async function main() {
  const args = process.argv.slice(2);

  if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    printUsage();
  }

  const mode = args[0];

  // Parse options first so the override modes can validate IDs against data
  let artifactPath = "output/improbib.json";
  let limit = 30;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--artifact-path") artifactPath = args[++i];
    if (args[i] === "--overrides-path") process.env.REVIEW_OVERRIDES_PATH = args[++i];
    if (args[i] === "--merges-path") process.env.WORK_MERGES_PATH = args[++i];
    if (args[i] === "--limit") limit = parseInt(args[++i]) || 30;
  }

  const data = await loadArtifact(artifactPath);

  // Modes that only write an override
  if (mode === "--reject") {
    if (args.length < 3) printUsage();
    await assertElementsExist(data, [args[1], args[2]]);
    await addOverride({
      type: "reject_match",
      elementA: args[1],
      elementB: args[2],
    });
    return;
  }

  if (mode === "--add-match") {
    if (args.length < 3) printUsage();
    await assertElementsExist(data, [args[1], args[2]]);
    await addOverride({
      type: "add_match",
      elementA: args[1],
      elementB: args[2],
    });
    return;
  }

  if (mode === "--add-variation") {
    if (args.length < 4) printUsage();
    await assertElementsExist(data, [args[1], args[2]]);
    await addOverride({
      type: "add_variationOf",
      fromElementId: args[1],
      toElementId: args[2],
    });
    return;
  }

  // ── Modes that write a duration verdict into duration-overrides.json (ADR-0023) ──

  if (mode === "--durations") {
    printDurationQueue(data, limit);
    return;
  }

  if (mode === "--set-duration") {
    const ref = args[1];
    const min = Number(args[2]);
    const max = Number(args[3]);
    if (!ref || !Number.isFinite(min) || !Number.isFinite(max)) printUsage();
    if (!(min > 0 && min <= max && max <= 240)) {
      console.error(`Ungültige Spanne: ${args[2]}–${args[3]} Minuten (0 < min ≤ max ≤ 240).`);
      process.exit(1);
    }
    await addDurationVerdict(data, ref, "correct", [min, max]);
    return;
  }

  if (mode === "--open-duration") {
    if (args.length < 2) printUsage();
    await addDurationVerdict(data, args[1], "open");
    return;
  }

  if (mode === "--confirm-duration") {
    if (args.length < 2) printUsage();
    const work = findWork(data, args[1]);
    if (!work) process.exit(1);
    const estimates = estimatePeerDurations(peerRowsFromArtifact(data));
    const estimate = estimates.get(work.id);
    if (!estimate) {
      console.error(
        `Für "${work.name}" gibt es keine Peer-Spanne zu bestätigen — nimm --set-duration.`,
      );
      process.exit(1);
    }
    await addDurationVerdict(data, args[1], "confirm", [estimate.min, estimate.max]);
    return;
  }

  // ── Modes that write a binding decision into work-merges.json (ADR-0020) ──

  if (mode === "--confirm") {
    const ref = args[1];
    if (!ref) printUsage();
    const confidenceArg = flagValue(args, "--confidence");
    const confidence = confidenceArg !== undefined ? Number(confidenceArg) : 0.95;
    if (!Number.isFinite(confidence) || confidence <= 0 || confidence > 1) {
      console.error(`Invalid --confidence: ${confidenceArg ?? ""}`);
      process.exit(1);
    }
    const work = findWork(data, ref);
    if (!work) process.exit(1);
    if (work.memberIds.length < 2) {
      console.error(`"${work.name}" has a single member — nothing to confirm.`);
      process.exit(1);
    }

    // A curated merge overrides the veto (ADR-0020), so an overlapping
    // separate entry deserves a look before it is silently superseded.
    const separatePairs = await loadSeparatePairs();
    const conflicts: string[] = [];
    for (const a of work.memberIds) {
      for (const b of work.memberIds) {
        if (a < b && separatePairs.has([a, b].sort().join("|"))) {
          conflicts.push(
            `${data.elementById.get(a)?.name ?? a} ↔ ${data.elementById.get(b)?.name ?? b}`
          );
        }
      }
    }
    if (conflicts.length > 0) {
      console.warn(`Warning: this merge supersedes a separate veto for:`);
      for (const c of conflicts) console.warn(`  ${c}`);
      console.warn(
        `Remove the separate entry if the veto is no longer intended.\n`
      );
    }

    const names = work.memberIds.map(
      (id) => data.elementById.get(id)?.name ?? id
    );
    const reason =
      flagValue(args, "--reason") ??
      `Confirmed via review.ts --confirm: the ${work.memberIds.length} members describe one work.`;
    const result = await appendCuratedMerge(workMergesPath(), {
      ids: work.memberIds,
      names,
      languageCode: work.languageCode as "de" | "en",
      confidence,
      method: "review-confirm",
      reason,
      decidedBy: "review",
    });
    if (result.status === "covered") {
      console.log(
        `Already curated — ${JSON.stringify(result.existing?.names ?? result.existing?.ids)} covers this work. Nothing written.`
      );
    } else {
      console.log(`Curated merge appended to ${workMergesPath()}:`);
      console.log(
        `  ${names.join(" + ")} [${work.languageCode}] conf ${confidence}`
      );
    }
    printDecisionNextSteps();
    return;
  }

  if (mode === "--separate") {
    if (args.length < 3) printUsage();
    const a = resolveElementRef(data, args[1]);
    if (!a) process.exit(1);
    const b = resolveElementRef(data, args[2]);
    if (!b) process.exit(1);
    if (a.identifier === b.identifier) {
      console.error("Both arguments resolve to the same element.");
      process.exit(1);
    }
    if (a.languageCode !== b.languageCode) {
      console.warn(
        `Note: different languages (${a.languageCode}/${b.languageCode}) — such pairs never merge anyway; this records the decision.`
      );
    }
    const reason =
      flagValue(args, "--reason") ??
      `Separated via review.ts --separate: two different works.`;
    const result = await appendSeparate(workMergesPath(), {
      ids: [a.identifier, b.identifier],
      names: [a.name, b.name],
      languageCode: a.languageCode as "de" | "en",
      confidence: 0.7,
      method: "review-separate",
      reason,
      decidedBy: "review",
    });
    if (result.status === "covered") {
      console.log(
        `Already separated — ${JSON.stringify(result.existing?.names ?? result.existing?.ids)} covers this pair. Nothing written.`
      );
    } else {
      console.log(`Separate veto appended to ${workMergesPath()}:`);
      console.log(`  ${a.name} ≠ ${b.name} [${a.languageCode}]`);
    }
    printDecisionNextSteps();
    return;
  }

  switch (mode) {
    case "--clusters":
      showClusters(data, limit);
      break;
    case "--pending":
      await showPending(data, limit);
      break;
    case "--hubs":
      showHubs(data, limit);
      break;
    case "--element":
      if (args.length < 2) printUsage();
      showElement(data, args[1]);
      break;
    case "--random":
      showRandom(data, parseInt(args[1]) || 5);
      break;
    default:
      console.error(`Unknown mode: ${mode}`);
      printUsage();
  }
}

await main();
