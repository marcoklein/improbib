# ADR-0018: The repository publishes one JSON; impromat is the application

- **Date**: 2026-12-06
- **Status**: accepted
- **Source**: Plan 0001 (layering principle), Plans 0003/0004 (the app built here), impromat `src/modules/improbib-importer`

## Context

Plan 0001 stated the layering principle: "The application is a separate
concern. The graph is the contract. Nothing leaks through from sources or
scraping." Despite that, Plans 0003/0004 built an application *inside* this
repository: a query layer (`src/query/`), a search and workshop-planner API,
and four HTML pages (`index`, `status`, `elements`, `workshop`).

Meanwhile the real consumer took a different path. Impromat's
`improbib-importer` reads exactly one endpoint — `GET /improbib.json` — and
impromat already owns the planner and the element pages. The in-repo app had
no consumer, and it maintained a second, divergent planner: `suitable-for.ts`
derived warmup/performance classifications with different rules than
`work-fit.ts` in the publish layer, so the prototype and impromat disagreed
about the same element.

## Decision

Improbib's product is the artifact. The repository keeps the factory
(scrape → normalize → vocabulary → dedup → works → assemble), the human QA
tooling, and a minimal host.

- **Removed**: `src/query/` (graph index, search, similarity, suitable-for,
  workshop planner), the `POST /api/search`, `GET /api/elements*` and
  `POST /api/workshop/plan` endpoints, and `public/elements.html`,
  `public/workshop.html`, `public/graph.html`.
- **Kept**: `src/serve.ts` as a minimal artifact host and pipeline runner
  (ADR-0010): file serving (`/improbib.json`, `/raw/*`, `/normalized/*`,
  `/vocabulary.json`, `/graph.json`, `/status`), the manual pipeline triggers,
  and the daily 04:00 UTC chain. `index.html` (stats) and `status.html`
  remain, with corrected source and license attribution: two sources, the
  license named per source, no blanket claim.
- **graph.json stays internal**: ~~it remains derived daily because the review
  workflow (`review.ts --clusters/--hubs`) is built on it, but it is a QA view,
  not a published contract.~~ Superseded one day later by
  [ADR-0019](./0019-one-artifact.md): the graph layer was removed entirely.
  Correction to the note below: the dedup overrides and `add_variationOf`
  parent links were already applied at assembly time — they were artifact
  inputs, not graph-only patches. They live on as
  `src/normalize/review-overrides.ts` + `review-overrides.json`.
- **Impromat is the sole application.** App-level features (search UX,
  planning, browsing) are built there, on top of the artifact.

## Consequences

- The artifact contract is unchanged (schemaVersion 2, same fields); impromat
  notices nothing. The impromat importer URL keeps working.
- The two-planner duplication ends. Plan 0005's planner rebalancing
  (§3.3) moves entirely to impromat; improbib's share of 0005 is the data
  axes (`kind`, `roles`, `entryCost`, `durationSource`).
- The repo loses its built-in data-browsing UI; impromat's element page is
  the feedback loop for data quality.
- `suitable-for.ts` is gone with the app layer; presentation classification
  is a consumer concern.
- Plans 0003 and 0004 are historical: they describe the app that was
  removed. Banners mark them superseded by this ADR.
- Follow-up candidates (not part of this cut): `mergeConfidence` per work
  in the artifact so consumers can flag weak merges; `LICENSE` for the code
  and `DATA-LICENSE.md` for the per-element share-alike obligations.
