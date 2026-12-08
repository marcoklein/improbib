# ADR-0021: Dedup verdicts are decided once and confirmed by review

- **Date**: 2026-12-08
- **Status**: accepted
- **Source**: nightly chains of 2026-12-07/08, ADR-0011, ADR-0020

## Context

ADR-0020 made human review binding, but only for pairs a human had already
decided. Every other pair was re-decided by the matcher on each run:

- The dedup stage's cache was stage-level: one hash over all elements, so a
  single new page re-scored every candidate pair.
- The write-back replaced `relatedIdentifiers` wholesale, so a pair merged at
  0.9 one night could score 0.8 the next and silently vanish (observed: the
  Conducted Story family oscillated; Family Dinner ↔ Ding Dong merged at
  0.85 one day after the review decided `separate`).
- Temperature was already 0 — the nondeterminism came from the fallback model
  chain and server-side variance, so no parameter could remove it.

Stage 1 and the works stage already cache per content hash; Stage 4 was the
only stage that re-decided everything.

## Decision

### 1. Pair-verdict cache (`src/normalize/dedup-pair-cache.ts`)

The LLM decides each candidate pair **once**. The verdict is stored in
`output/.dedup-pairs.json` keyed by the unordered pair id, valid while both
elements' content fingerprints (name, description, mechanics, skills — exactly
the matcher prompt inputs) are unchanged:

- A changed page re-scores only its own pairs.
- A not-returned pair is a "no match" verdict and is cached too — without
  negative caching every run would re-ask the same rejected pairs.
- A model chain change (`DEDUP_MODELS`) voids all verdicts at once.
- Verdicts whose elements vanished (same-page merges, removed pages) are
  pruned on save.
- A fully-cached batch cell is skipped: the nightly API cost becomes
  delta-only instead of the full matrix.

### 2. Separations veto at write time

`applySeparateVeto` removes reviewed-separate pairs from the match map before
the write-back, so a human-decided pair never gets a machine score written
into the artifact. The assembly-level guard (ADR-0020) stays as the backstop
for files written before this existed.

### 3. Confirmation workflow (`src/review.ts`)

- `--pending` lists the review queue: merged works held together only by
  machine verdicts (no curated group covers their members), weakest
  confidence first. A work that spans two curated groups is pending too —
  the machine chained members across a human boundary.
- `--confirm <work>` promotes the work's current member group into a curated
  `merges` entry (default confidence 0.95, `decidedBy: review`). Binding via
  ADR-0020, and the work leaves the queue.
- `--separate <a> <b>` records the reviewed veto pair in `separate`.

## Consequences

- The artifact **converges**: after the one-time cache fill, membership only
  changes when content changes or a human decides.
- Machine errors freeze too — until a review corrects them. That is the
  accepted trade: a wrong verdict that is stable and visible in the queue
  beats a correct verdict that may not survive the night.
- Over time the queue shrinks towards zero as decisions accumulate; every
  row in `work-merges.json` carries a human stamp (`decidedBy`).
- The stage hash now keys on the same fingerprints as the cache, so
  "something changed" means the same thing in both places.
