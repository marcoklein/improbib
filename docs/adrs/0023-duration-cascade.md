# ADR-0023: Duration cascade — peers, verdicts, and the source that always wins

- **Date**: 2026-12-11
- **Status**: accepted
- **Source**: cross-cutting

## Context

73 % of the works publish no duration: the sources state one almost never
(the evidence grammar accepts only ten), and the extraction estimates only
when the text suggests a time. The planner therefore budgets phases instead
of timing works. The gap is not a scrape bug — an infobox template never had
a duration row — so filling it means deriving, and deriving honestly.

Three findings shaped the decision:

- A deterministic anchor (steps × minutes-per-step) fails the gold audit:
  only 2 of 9 stated durations within ±30 %. It misreads rounds, discovery
  games and slow-motion pieces.
- Peer spans from similar labelled works carry 5 of 9 stated durations
  inside their quartile span — the honest output unit is a span, not a point.
- Half the formats are stage-only (`usage: show`): their duration belongs to
  the evening, not the work. Forcing a number onto a jam night or a touring
  longform publishes a measurement that nobody made.

Rejected alternatives: publishing the extraction guess everywhere (presents
an estimate as a measurement — exactly what the evidence grammar exists to
prevent); pure anchor arithmetic (the gold audit); semi-supervised
self-training on derived durations (circular, unmeasurable drift);
parameter tuning on the gold set (nine examples are a tripwire, not a
training set).

## Decision

Every work gets its duration from a cascade, and the first matching step
publishes:

1. **stated** — the evidence grammar keeps owning this; nothing derived may
   touch it.
2. **a human verdict**, bound in `duration-overrides.json` per work and
   content-hash, with the same staleness rule as the dedup overrides: a
   changed page voids the verdict back into review. Verdicts are `correct`
   (bind a human span), `confirm` (freeze the presented peer span) and `open`
   (no duration — the evening owns it). A human span publishes as
   `inferred`: a human estimate is not a source statement.
3. **a peer span** — the median of the ten most similar labelled works of
   the same kind, published as its `⌁ inferred` midpoint; the quartile
   span stays for the review queue and never enters the artifact. Similarity
   runs over skills, mechanics tokens, step count and level; translation
   families never vouch for themselves.

The review queue ranks the works a human verdict pays on: stage-only
formats first (open or number?), then wide peer spans, then thin
neighbourhoods. Dense, narrow neighbourhoods publish without a verdict.

The benchmark is part of the design: the stated durations stay a frozen gold
audit (`scripts/duration-bench.ts`), the labelled catalog a leave-one-out
drift check, and both run against the production artifact, never the
checkout.

## Consequences

The catalog's duration coverage rises from 27 % to ~93 % (the rest are
non-playable kinds that never publish one), every published value keeps its
source label, and the planner can time slots from works instead of phases.

Durations become estimates in practice — the `⌁` glyph carries that, and
consumers must keep treating `inferred` minutes as a midpoint, not a fact.
The peer layer is deterministic and free, but it cannot read a page: works
whose neighbours genuinely disagree stay visibly uncertain in the queue,
which is where an LLM escalation pass earns its cost — it must beat the gold
audit before it publishes anything. Stage formats keep a typical duration
until a human verdict marks them open; the improvtree usage-guard keeps
them out of rehearsal plans either way.
