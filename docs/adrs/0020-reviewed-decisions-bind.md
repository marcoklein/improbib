# ADR-0020: Reviewed decisions bind the matcher

- **Date**: 2026-12-08
- **Status**: accepted
- **Source**: nightly chain of 2026-12-08, work-merges.json, ADR-0019

## Context

The dedup stage re-runs whenever its input hash changes — any new or
re-extracted element shifts it — and its LLM pass is nondeterministic. On the
night of 2026-12-08 this became visible in the published artifact within one
day of human review:

- **Family Dinner ↔ Ding Dong** merged at 0.85, one day after the review had
  decided `separate` (family-dinner scene vs. a Day-in-the-Life variation).
- **Conducted Story-Die/-Show/-Back** fell out of the Conducted Story work
  when the re-run scored their pairs below the threshold, after a previous
  run had scored them above it. The work's membership oscillated with every
  dedup pass.

Both lists in `work-merges.json` were documentation without a consumer
(ADR-0019 noted this for `variants`): a `separate` decision could not stop a
machine pair, and a `variants` entry could not create a variation link.

## Decision

Human review is binding; the machine cannot overrule it in either direction.

- **`separate` is a veto in clustering.** `buildSameLanguageClusters`
  receives the reviewed pairs (`loadSeparatePairs`) and skips any
  `relatedIdentifiers` union between them, whatever the current run scored.
  Curated merge groups are unaffected — they seed clusters directly and stay
  the positive human decision.
- **Variation links are wired through `add_variationOf` overrides.** A page
  reviewed as a named variation keeps its own work and links to its parent
  via `review-overrides.json`, which assembly applies. The Conducted
  trio (-Die, -Show, -Back) is linked this way, and its `separate` entry
  keeps future dedup runs from re-merging the family.

## Consequences

- Reviewed content is stable across dedup re-runs; only machine-only merges
  can still shift, which is inherent to the LLM matcher (ADR-0011) and
  visible through `mergeConfidence`.
- The 27 pre-existing `separate` entries become effective retroactively; any
  pair among them that a machine run had merged splits again, which is the
  review's intent.
- New separations no longer need a parallel `reject_match` override — the
  list entry is enough.
