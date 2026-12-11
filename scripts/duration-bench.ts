#!/usr/bin/env bun
import { existsSync, readFileSync } from "node:fs";
import {
  estimatePeerDurations,
  MIN_NEIGHBOURS_PUBLISH,
  PLAYABLE_PEER_KINDS,
  type PeerRow,
} from "../src/publish/duration-peers";
import { decideDurations } from "../src/publish/duration-overrides";

/**
 * The duration benchmark (ADR-0023): the source measures the method.
 *
 *   GOLD    the stated durations — the only source truth in the catalog,
 *           never training material. The peer layer must carry the stated
 *           number inside its span for most of them; a blind LLM pass has
 *           to beat this before it may publish anything.
 *   SILVER  leave-one-out over every labelled playable work, honest by
 *           family (translation twins never vouch for each other).
 *   WHAT IF the publish simulation: how the catalog would look after
 *           the peer layer and no human verdicts.
 *
 * Usage:
 *   bun run scripts/duration-bench.ts [--artifact-path improbib.json]
 * For production data: curl -O https://improbib.host.impromat.app/improbib.json
 */

const args = process.argv.slice(2);
let artifactPath = "output/improbib.json";
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--artifact-path") artifactPath = args[++i];
}
if (!existsSync(artifactPath)) {
  console.error(`Artifact nicht gefunden: ${artifactPath}`);
  console.error("  curl -O https://improbib.host.impromat.app/improbib.json");
  process.exit(1);
}
const artifact = JSON.parse(readFileSync(artifactPath, "utf8")) as {
  works: {
    id: string;
    name: string;
    translationId: string | null;
    canonicalElementId: string;
    memberIds: string[];
    durationMinutes: number | null;
    durationSource: string | null;
  }[];
  elements: {
    identifier: string;
    name: string;
    normalized?: {
      kind?: string;
      skills?: string[];
      mechanics?: string[];
      howToPlay?: { steps: unknown[] } | null;
      practical?: { difficulty?: string };
    } | null;
  }[];
};

const elementById = new Map(artifact.elements.map((e) => [e.identifier, e]));
const rows: PeerRow[] = artifact.works.map((work) => {
  const canonical =
    elementById.get(work.canonicalElementId)
    ?? elementById.get(work.memberIds[0] ?? "");
  const n = canonical?.normalized;
  const mechanicsTokens = [
    ...new Set(
      (n?.mechanics ?? [])
        .join(" ")
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((token) => token.length >= 3),
    ),
  ];
  return {
    workId: work.id,
    name: work.name,
    kind: n?.kind ?? "concept",
    translationId: work.translationId ?? null,
    skills: n?.skills ?? [],
    mechanicsTokens,
    stepsCount: n?.howToPlay?.steps.length ?? 0,
    difficulty: n?.practical?.difficulty ?? null,
    usage: [],
    durationMinutes: work.durationMinutes,
  };
});

const med = (values: number[]): number =>
  values.sort((a, b) => a - b)[Math.floor(values.length / 2)];

// ── GOLD: stated durations, unique by name, predicted as if unlabelled ──
const gold = new Map<string, { row: PeerRow; stated: number }>();
for (const row of rows) {
  if (row.durationMinutes == null) continue;
  const work = artifact.works.find((w) => w.id === row.workId)!;
  if (work.durationSource !== "stated") continue;
  if (!gold.has(row.name)) gold.set(row.name, { row, stated: row.durationMinutes });
}
let goldInSpan = 0;
let goldPoint = 0;
console.log(`── GOLD (${gold.size} unikate stated-Dauern — Tripwire, kein Training) ──`);
for (const { row, stated } of gold.values()) {
  const unlabelled = [{ ...row, durationMinutes: null }, ...rows.filter((r) => r.workId !== row.workId)];
  const estimate = estimatePeerDurations(unlabelled).get(row.workId);
  if (!estimate) {
    console.log(`  ${row.name}: keine Peer-Spanne (${row.kind})`);
    continue;
  }
  const inSpan = stated >= estimate.min && stated <= estimate.max;
  const point = Math.abs(estimate.minutes - stated) / stated <= 0.3;
  goldInSpan += inSpan ? 1 : 0;
  goldPoint += point ? 1 : 0;
  console.log(
    `  ${row.name} [${row.kind}]: stated ${stated}′ · Peers ${estimate.minutes}′ [${estimate.min}–${estimate.max}′] ${inSpan ? "· in Spanne" : "· AUSSERHALB"}`,
  );
}
console.log(
  `  Gold: stated ∈ Spanne ${goldInSpan}/${gold.size} · Punkt in ±30 %: ${goldPoint}/${gold.size}`,
);

// ── SILVER: leave-one-out, family-honest ──
const relErrors: number[] = [];
let covered = 0;
let predicted = 0;
for (const row of rows) {
  if (row.durationMinutes == null) continue;
  if (!PLAYABLE_PEER_KINDS.has(row.kind) || row.stepsCount === 0) continue;
  const unlabelled = [{ ...row, durationMinutes: null }, ...rows.filter((r) => r.workId !== row.workId)];
  const estimate = estimatePeerDurations(unlabelled).get(row.workId);
  if (!estimate) continue;
  predicted++;
  relErrors.push(Math.abs(estimate.minutes - row.durationMinutes) / row.durationMinutes);
  covered += row.durationMinutes >= estimate.min && row.durationMinutes <= estimate.max ? 1 : 0;
}
console.log(`\n── SILBER (LOO über ${predicted} gelabelte Werke, familien-ehrlich) ──`);
console.log(
  `  Median-Δ ${Math.round(100 * med(relErrors))} % · in ±30 %: ${Math.round(100 * relErrors.filter((e) => e <= 0.3).length / predicted)} % · eigene Dauer ∈ [p25–p75]: ${Math.round(100 * covered / predicted)} %`,
);

// ── WHAT IF: publish simulation with no human verdicts ──
const targets = rows.filter(
  (r) => r.durationMinutes == null && PLAYABLE_PEER_KINDS.has(r.kind) && r.stepsCount > 0,
);
const estimates = estimatePeerDurations(rows);
const publishable = new Map(
  [...estimates.entries()]
    .filter(([, e]) => e.neighborCount >= MIN_NEIGHBOURS_PUBLISH)
    .map(([id, e]) => [id, { minutes: e.minutes }]),
);
const decisions = decideDurations({
  overrides: [],
  fitDurations: new Map(
    rows.map((r) => [
      r.workId,
      artifact.works.find((w) => w.id === r.workId)!.durationSource === "stated"
        ? { minutes: r.durationMinutes ?? 0, source: "stated" as const }
        : r.durationMinutes != null
          ? { minutes: r.durationMinutes, source: "inferred" as const }
          : null,
    ]),
  ),
  peerCandidates: publishable,
  contentHashes: new Map(),
});
let withDuration = 0;
for (const value of decisions.published.values()) if (value) withDuration++;
const before = rows.filter((r) => r.durationMinutes != null).length;
console.log(`\n── WHAT IF (Peer-Schicht, ohne menschliche Urteile) ──`);
console.log(`  mit Dauer: ${before} → ${withDuration} von ${rows.length} Werken`);
console.log(
  `  ohne Dauer: ${rows.length - withDuration} (${Math.round(100 * (rows.length - withDuration) / rows.length)} %) — dünne Nachbarschaften warten auf die Queue oder das LLM`,
);
