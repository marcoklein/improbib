# ADR-0022: A player count carries its provenance

- **Date**: 2026-12-09
- **Status**: accepted

## Context

The rehearsal-planning query "what works with three players tonight?" could
not be answered at the work level at all — although most of the data was
already there, in two very different qualities:

- The improwiki infobox states a player range on 991 of 1,418 elements
  ("Anzahl Spieler: 4 bis 6"), parsed deterministically at scrape time into
  `playerCountMin`/`playerCountMax`. learnimprov has no such field.
- The extraction model reads the page body into `practical.groupSize`
  (1,138 elements, 805 of them a lone lower bound — "ab 2 Spielern").

Neither reached the works: `artifactWorkSchema` had no player fields, so the
consumer could not filter by group size — for a probe the more important axis
than the duration. And the group size alone would repeat the mistake
ADR-0017 fixed for durations: a model view published as a measurement.

Rejected alternative: an evidence grammar over prose ("für 2 Spieler") to
upgrade group sizes to `stated`. It would add little — the infobox already
carries the structured statements — and cost the same careful grammar round
the duration needed, for the source with the weaker coverage.

## Decision

One player range per work with one provenance, derived at publish time in
`src/publish/player-count.ts`, mirroring ADR-0017. No additional model call.

- **`stated`** is a member's infobox range — canonical member preferred,
  otherwise the first member in the stable order. The infobox is a
  structured measurement the page makes; the deterministic parse is the
  evidence, so no grammar is needed.
- **`inferred`** is the canonical member's extracted `groupSize` — for a
  merged work the merged unit's extraction, so work and members cannot
  disagree.
- A stated range always beats an inferred one. Bounds that fail the
  plausibility checks (integer, at least one player, max at least min) are
  dropped, not repaired: for the infobox pair one bad bound kills the range,
  for the extraction only itself. False negatives are accepted; a false
  positive is not.
- Artifact: `works[].playerCountMin`, `playerCountMax` and
  `playerCountSource` are always present and null together; only `max` may
  be null while `min` is set ("ab 2 Spielern"). Non-playable kinds publish
  none, like the duration.
- `findWorkFitProblems` (unit tests and gate 7) rejects a count without its
  source, a source without a count, an invalid range, a `stated` count no
  member's infobox backs, an inferred count while a member states one, and
  a work that publishes nothing although its sources name one.

## Consequences

- On the artifact of 2026-12-09: 918 stated / 285 inferred / 158 without —
  **88 % of works are group-filterable** (games and exercises 92 %, formats
  82 %, the formats almost entirely inferred). The duration axis reaches
  27 %; for planning by head count this is the stronger axis.
- Most inferred ranges carry only a lower bound, so the consumer filters
  "works from X players" rather than an exact head count.
- learnimprov works rely on the extraction and stay `inferred`. A future
  prose grammar could upgrade them, under the same false-positive rule as
  the duration.
- Purely additive like ADR-0017: elements keep their raw infobox fields and
  their own `groupSize`; the work is the one decided place. Reverting
  removes the fields and changes nothing else.
