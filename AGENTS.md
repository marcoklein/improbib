# AGENTS.md

## Setup

- Runtime: [Bun](https://bun.sh/) (`brew install bun`)
- `bun install`

## Commands

```sh
bun run src/analyze.ts    # run scraper
bun run src/reparse.ts    # re-parse improwiki from .cache (no network), then assemble
bun run assemble          # rebuild output/improbib.json from raw + normalized (no network)
bun run backfill:attribution  # fill authors/lastModified from .cache (no network)
bun run splits            # audit collection pages + build/normalize split children (LLM, cached)
bun run src/normalize/normalize.ts            # run normalization (Stage 1: LLM extraction only)
bun run src/normalize/normalize.ts --works    # one extraction per reviewed work merge (add --dry-run to preview)
bun run src/normalize/normalize.ts --vocabulary  # run vocabulary canonicalization (Stage 3: deterministic clustering)
bun run src/normalize/normalize.ts --dedup        # run cross-source dedup (Stage 4: deterministic + LLM matching)
bun run src/works-test.ts "<name>"           # one extraction from all sources of a work (LLM)
bun run src/review.ts --clusters               # review merged works (sorted by weakest merge confidence)
bun run src/review.ts --pending                # review queue: machine-only merged works, weakest first
bun run src/review.ts --confirm <work-id>      # promote a machine merge into a curated merge (binds, ADR-0020)
bun run src/review.ts --separate <a> <b>       # veto a pair as two different works (binds)
bun run src/review.ts --hubs                   # show top skill/mechanic/tag hubs by element count
bun run src/review.ts --element <name-or-id>   # show full element details
bun run src/review.ts --random <N>             # show N random works with content
bun run src/review.ts --durations             # duration queue: works without a duration, ranked by review yield
bun run src/review.ts --set-duration <work> <min> <max>   # bind a human duration span (binds, ADR-0023)
bun run src/review.ts --confirm-duration <work>           # confirm the presented peer span (binds)
bun run src/review.ts --open-duration <work>              # duration belongs to the evening — none is published (binds)
bun run scripts/duration-bench.ts            # duration cascade benchmark: gold audit + leave-one-out vs the artifact
bun test                   # run tests (bun:test)
bun run gate               # run the ten quality gates, write output/run-report.json
```

### Normalization environment

- `NORMALIZE_API_ENDPOINT` — OpenAI-compatible chat-completions endpoint for the LLM stages. Defaults to `https://opencode.ai/zen/v1/chat/completions`; set it to switch gateways (same model name, different account) without a code change.
- `NORMALIZE_API_SESSION` — OpenCode Go session id, sent as the `x-opencode-session` header. The Go subscription endpoint (`https://opencode.ai/zen/go/v1/chat/completions`) requires it; when the variable is unset the header is omitted, so other gateways never see it.
- `NORMALIZE_FORCE_IDS` — maintenance hook: comma-separated element identifiers that bypass the cache and are re-extracted even when their content hash and contract still match. Use it to re-extract specific elements after a prompt or quality change. In the works stage one listed member re-extracts its whole merged unit; the contract version is not bumped.
- `NORMALIZE_API_REFRESH_TOKEN` — OAuth refresh token for the extraction credential. When set, an expired or rejected access token is renewed automatically. Unset: no refresh is attempted, behaviour is unchanged.
- `NORMALIZE_API_EXPIRES_AT` — optional epoch milliseconds at which the access token expires. When set and reached, the credential is refreshed before the first API call instead of waiting for a 401.
- `NORMALIZE_API_REFRESH_ENDPOINT` — optional token endpoint. Defaults to `https://opencode.ai/console/auth/oauth/token` (discovered from `https://opencode.ai/console/.well-known/oauth-authorization-server`).
- `NORMALIZE_API_CLIENT_ID` — optional public OAuth client id. Defaults to `https://opencode.ai/oauth/opencode/client.json`, the OpenCode CIMD document; no client secret is used.

The credential is refreshed at most once per API call: proactively when `NORMALIZE_API_EXPIRES_AT` has passed, or after one authentication failure (401 / `api_key_expired`), followed by one retry. A failed refresh throws a clear error instead of returning stale cached data. Rotated credentials are written to `<storage>/.opencode-credential.json` (gitignored), which is preferred over the environment on start so a rotated refresh token survives a restart. A provider-side rotation can still invalidate the copy stored by the local CLI; if refresh starts returning `invalid_grant`, re-authenticate with `opencode auth login` and update `NORMALIZE_API_REFRESH_TOKEN`.

```sh
NORMALIZE_API_ENDPOINT=https://opencode.ai/zen/go/v1/chat/completions \
NORMALIZE_API_SESSION=ses_123 NORMALIZE_FORCE_IDS=abc,def \
bun run src/normalize/normalize.ts
```

### Quality gates

`bun run gate` (`scripts/gate.ts`) runs the ten verification gates over
`output/` and writes `output/run-report.json`:

1. normalized works — work/member coverage against `work-merges.json`, non-empty summaries and descriptions
2. per-source — element counts, merged members found per source, summary parity
3. steps — p50/p95/max and no element over eight steps
4. skills — only vocabulary ids, distribution, zero-skill count
5. practical — usage/requires coverage and valid usage values
6. languages — no work contradicts or mixes member languages
7. artifact — element/work counts, every work has sources and a license, merged groups map to exactly one work, work fit (kind present, no roles on non-playable kinds, no glossary work with show, every duration carries its source, a `stated` duration is backed by the source text, every player count carries its source, a `stated` player count is a member's infobox range, and an `inferred` one is the canonical extraction's group size)
8. duplicate hashes — duplicate normalized content hashes match the reviewed merge groups
9. merges — every multi-member work publishes a valid `mergeConfidence`, single-member works publish none
10. normalized — at least 99 % of elements have a normalized block

The command exits non-zero when any gate fails. The report shape and numbers are the deployment contract; keep them stable when changing the gates.

## Architecture

- `src/analyze.ts` — CLI entry point for the scraper
- `src/index.ts` — library entry (exports `Improbib` class, `readImprobibJson`)
- Scraper pipeline in `src/scrape-improwiki.ts` scrapes improwiki.com, follows translation links, processes HTML→Markdown, and writes output
- `src/publish/` is the published model: `build-works.ts` aggregates source elements into language-homogeneous works (canonical member, translation group, variant links) and `build-artifact.ts` joins them with normalized content
- `src/publish/work-fit.ts` derives `kind` (format/game/exercise/collection/concept/audienceQuestion) and `roles` (warmup/show, strong/inferred) from tags and the page body; only playable kinds may carry roles (ADR-0016). It also owns the work's one duration and its `durationSource`, and its one player range with `playerCountSource` (ADR-0022)
- `src/publish/duration-evidence.ts` decides whether a work's number is `stated` (a source sentence names it) or `inferred` (the model guessed it); only `stated` may drive strict time fitting
- Duration cascade (ADR-0023): `src/publish/duration-peers.ts` fills works the source never timed from similar labelled works (median published as `inferred`, quartile spans stay for the queue), `src/publish/duration-overrides.ts` binds human verdicts — `correct`/`confirm` (span) or `open` (no duration, the evening owns it) — content-hash bound like the dedup overrides; `src/review.ts --durations` ranks the queue (stage-only formats first, then wide spans), and `scripts/duration-bench.ts` keeps the stated durations a frozen gold audit — never training material
- `src/publish/player-count.ts` derives the work's one player range: a member's infobox range (`Anzahl Spieler: 4 bis 6`, deterministically parsed at scrape time) publishes as `stated`, the canonical extraction's `groupSize` as `inferred`, and a stated range always wins (ADR-0022)
- `src/assemble.ts` writes `output/improbib.json` (schemaVersion 2: `elements` + `works` + `collections`)
- The artifact ships the skill vocabulary as top-level `skills[]` (`id`, `de`, `en`, `definitionDe`, `definitionEn`), sourced from `src/normalize/skills.ts`
- `src/serve.ts` is a minimal artifact host and pipeline runner (daily 04:00 UTC chain, ADR-0010): it serves the output files plus manual pipeline triggers. The application layer (query API, search, workshop planner, element/graph UIs) was removed — impromat is the application and consumes only `GET /improbib.json`
- `src/split/` detects pages that describe several independent games: LLM audit, deterministic guards for version/category headings, children in `output/splits/*.json`, normalized children in `output/normalized-splits/*.json` (ADR-0015)
- Collection pages are removed from `elements`; the top-level `collections[]` keeps `id`, `name`, `url` and `childIds`
- Normalization layer in `src/normalize/` — 3-stage pipeline (LLM extraction, vocabulary canonicalization, cross-source dedup) per ADR-0008, ADR-0009, ADR-0011.
- Cross-source dedup in `src/normalize/element-dedup.ts` — deterministic (name + mechanic overlap + curated thesaurus) then LLM matching, runs after vocabulary canonicalization. Each pair's LLM verdict is decided once and cached per content fingerprint (`src/normalize/dedup-pair-cache.ts`, ADR-0021); later runs only score new or changed pairs, negative verdicts included. Reviewed separations are vetoed already at write time. Machine-only merged works surface in the review queue (`bun run src/review.ts --pending`) and become binding via `--confirm`/`--separate`.
- Work matching before extraction in `src/normalize/work-matching.ts` (deterministic title groups, 0.6–0.85 goes to review) and `src/works-review.ts` (LLM decision per review group). The reviewed result is committed in `work-merges.json`; the merged extraction prompt lives in `src/normalize/llm-client.ts` (`normalizeWork`).
- `src/normalize/normalize-works.ts` turns the reviewed merges into units, extracts one normalization per work into `output/normalized-works.json` (cached), and assembly copies it onto every member while `buildWorks` uses the same groups.
- Works carry `mergeConfidence` (`src/publish/build-works.ts`): the weakest confidence among the merge decisions that hold the members together — the reviewed group confidence for curated merges, the dedup pair score for automatic ones. `null` on single-member works; values below 0.85 deserve review via `bun run src/review.ts --clusters`.
- Review overrides in `src/normalize/review-overrides.ts` — human corrections to machine merges (`reject_match`, `add_match`, `add_variationOf`), stored in `review-overrides.json`, applied at assembly time. Stale ones (content hash changed) are skipped and reported.
- The `separate` list in `work-merges.json` is a binding veto in clustering (`loadSeparatePairs`, ADR-0020): a pair reviewed as different works can never re-merge, whatever a dedup re-run scores. `variants` entries stay documentation — wire a variation link with `--add-variation` so it takes effect.
- Review workflow via `src/review.ts` — `--clusters` (weak merges), `--hubs` (over-connected mechanics/skills/tags), `--element` (single element audit), `--random` (spot checks). Always review against the production artifact (`GET /improbib.json`), not the local checkout.
- Zod schema: `src/validation/improbib-schema.ts` — output array must be 400–3000 elements
- Tag vocabulary: `src/scraping/shared/tag-translations.ts` — canonical concepts with `axis`; unknown labels are reported in `meta.untranslatedTags`, never emitted as tag ids (ADR-0012)
- Published model: work / translation group / variant links, confidence threshold 0.85 (ADR-0013)
- Collection pages are audited and split into one element per game; the page itself moves to `collections` (ADR-0015)
- Attribution: `authors` only where a source attributes someone; improwiki editor names are personal data and are neither stored nor published

## Data access

- Always fetch scraped and normalized artifacts from the deployed server at `https://improbib.host.impromat.app/` rather than reading local `output/` files.
- Raw sources: `GET /raw/{source}.json`
- Normalized sources: `GET /normalized/{source}.json`
- Vocabulary: `GET /vocabulary.json`
- Artifact stats: `GET /stats` — element/work/mechanic/skill counts over the published artifact
- Status/metadata: `GET /`

## Key details

- `.cache/` — file-based HTTP cache (URL-encoded filenames). Entries older than 6 hours are re-fetched, so the daily scrape sees changed pages; `reparse` still reads any age. Delete the folder to force a full re-fetch.
- `output/` — all scraper output (gitignored). Includes `elements.json`, `improbib.json`, per-item `.html`/`.md`.
- `mergeElements()` is called 3 times in the pipeline — reordering breaks deduplication.
- Each element requires `tagIds` (≥1), markdown (10–10000 chars), and license `CC-BY-SA-3.0-DE`.

## QRSPI Workflow

For complex multi-file changes, use the QRSPI workflow. Type `/qrspi/` to see all phases.

1. `/qrspi/1_question` — Decompose task into neutral research questions
2. `/qrspi/2_research` — Answer questions with facts only (does NOT see the task)
3. `/qrspi/3_design` — Align on approach (MUST ask you questions first)
4. `/qrspi/4_structure` — Vertical slices with test checkpoints
5. `/qrspi/5_plan` — Tactical implementation details with checkboxes
6. `/qrspi/6_worktree` — Isolate in wt worktree (optional)
7. `/qrspi/7_implement` — Execute plan phase by phase
8. `/qrspi/8_pr` — Create PR grounded in design document

Start a fresh session between phases. Artifacts: `thoughts/qrspi/<id>/`.
