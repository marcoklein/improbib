# ADR-0019: One artifact — the graph layer is removed

- **Date**: 2026-12-06
- **Status**: accepted
- **Source**: ADR-0018 (app-layer removal), ADR-0011 (dedup), impromat improbib-importer

## Context

ADR-0018 removed the application layer but kept `graph.json` as an
"internal QA view". Reviewing what that view actually held showed that six of
its eight edge types are re-serializations of data the artifact already
carries (`mechanics`/`skills`/`tagIds` arrays, `translationId`, `memberIds`),
and the two unique ones had no consumer after the app cut: the merge
confidence (only the review tooling read it) and the `buildsOn`/`requires`
heuristics (planner-era leftovers).

The dual publication also created a second truth: the graph clustered
elements with its own rules and confidence flags, while the artifact's
merges came from `work-merges.json` plus the dedup threshold. Two answers to
"are these the same game" is one too many.

One correction to ADR-0018's record: its claim that `graph-overrides.json`
"patches only the graph" was wrong — the dedup overrides and `add_variationOf`
parent links were applied at **assembly** time all along, so they are artifact
inputs, not graph decorations. This ADR renames them accordingly.

## Decision

`improbib.json` is the one published artifact. The repository produces,
curates, and serves it; everything else is pipeline machinery.

- **Merge confidence moves into the artifact.** Every work publishes
  `mergeConfidence`: the weakest confidence among the merge decisions that
  hold its members together — the reviewed group confidence from
  `work-merges.json` for curated merges, the dedup pair score for automatic
  ones. `null` on single-member works. Consumers can flag values below 0.85.
- **The graph layer is deleted**: `src/graph/derive.ts`,
  `requirement-mapping.ts`, the graph tests, the `--graph` CLI stage, the
  daily-chain derivation step, and the `/graph.json` + `/api/graph`
  endpoints. Gate 9 becomes the **merges gate** (every multi-member work
  publishes a valid `mergeConfidence`; single-member works publish none) —
  a deliberate change of the gate report shape (`9_graph` → `9_merges`),
  documented here.
- **Review overrides stay, renamed.** `graph-overrides.json` becomes
  `review-overrides.json`, loaded from `src/normalize/review-overrides.ts`
  (moved from `src/graph/overrides.ts`). `reject_match` / `add_match` rewrite
  the dedup pairs before clustering; `add_variationOf` feeds work parent
  links. The edge-oriented override types parse for compatibility but have no
  application step.
- **`review.ts` reads the artifact.** `--clusters` lists merged works by
  weakest merge confidence, `--hubs` counts mechanics/skills/tags over
  elements, `--element` audits one element with its work context,
  `--random` spot-checks works. Production QA means downloading
  `GET /improbib.json`, not reading the local checkout.
- **`GET /stats`** replaces the homepage's `/graph.json` dependency with a
  small server-side summary over the artifact.
- The `review-graph` OpenCode skill is removed; the workflow is now short
  enough to live in AGENTS.md.

## Consequences

- One product, one truth. The merge question has exactly one answer, in the
  artifact, with its confidence attached.
- `buildsOn` and typed requirement nodes disappear. Both are derivable by a
  consumer from published fields (mechanic overlap, `practical.requires`)
  if a future need appears.
- `hasStatedDuration` loses its graph caller but stays internal to
  `duration-evidence.ts`, which the publish stage still uses.
- The gate report shape changes (`9_graph` → `9_merges`); the AGENTS.md gate
  list is updated with it. Gate 8 (duplicate hashes) is unaffected.
- impromat notices one additive field (`works[].mergeConfidence`) and nothing
  else; unknown fields are ignored by its importer today.
- Server surface shrinks to: static pages, `/status`, `/stats`,
  `/improbib.json`, `/raw/*`, `/normalized/*`, `/vocabulary.json`, and the
  pipeline triggers.
