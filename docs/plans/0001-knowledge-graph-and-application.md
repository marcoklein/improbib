# Plan 0001: Knowledge Graph & Application

## Vision

Improvisation theater has no structured, cross-source database connecting games, exercises, shows, skills, and mechanics. Existing resources (improwiki, learnimprov, IRC Wiki) are siloed, their tag systems are flat and source-specific, and workshop/show planning relies entirely on personal knowledge.

**Goal**: Derive a knowledge graph from scraped improv sources, enable human quality control, and build a workshop/show planning application on top of it.

## Architecture

```
┌──────────────────────────────────────────────────────────────────┐
│ Layer 3: Application                                            │
│ Workshop planner · Show set builder · Element browser           │
│ Consumes graph.json — has no knowledge of sources or scraping   │
├──────────────────────────────────────────────────────────────────┤
│ Layer 2.5: Human QA                                 │
│ Review, correct, enrich edges                      │
│ Produces overrides that merge into the final graph │
├──────────────────────────────────────────────────────────────────┤
│ Layer 2: Knowledge Graph                                         │
│ Consumes normalized elements + vocabulary + dedup               │
│ Derives source elements + canonical (reconciled) elements       │
│ Produces output/graph.json with canonicalOf and translationOf   │
├──────────────────────────────────────────────────────────────────┤
│ Layer 1.7: Cross-Source Dedup (ADR-0011)                        │
│ Deterministic matching (name + mechanic + thesaurus)            │
│ LLM matching with canonicalized mechanics/skills               │
│ Produces relatedIdentifiers on normalized elements              │
├──────────────────────────────────────────────────────────────────┤
│ Layer 1.5: Content Normalization             │
│ Structures raw markdown into sections        │
│ Extracts inline variations as sub-elements   │
│ Extracts cross-references between elements   │
│ → output/normalized/{source}.json            │
├──────────────────────────────────────────────────────────────────┤
│ Layer 1: Raw Sources (exists)                                   │
│ improwiki.com · learnimprov.com · wiki.improvresourcecenter.com │
│ Scrapes HTML + metadata → output/raw/{source}.json              │
│ Per ADR-0001 through ADR-0007                                   │
└──────────────────────────────────────────────────────────────────┘
```

Data flows one direction. Each layer produces a stable artifact, enabling independent iteration on downstream layers without re-running upstream ones.

## Layer 1: Raw Sources (exists)

Scrapes source websites, extracts metadata and raw HTML, resolves cross-page links (translation links), deduplicates by identifier. Each source produces `output/raw/{source}.json`.

This layer is already built. Existing ADRs document the decisions.

## Layer 1.5: Content Normalization ✅ Implemented

See [ADR-0008](../adrs/0008-normalization-layer.md) for detailed decisions.

### Problem

Source content is inconsistently structured. A single page may contain a game description, inline variations, tips, cross-references to other games, and pedagogical notes — all as unstructured HTML. Feeding this directly into graph derivation produces unreliable extraction.

### Pipeline

```
output/raw/{source}.json
  │
  ▼
turndown (HTML → markdown)
  │
  ▼
LLM extraction (opencode-go/deepseek-v4-flash via CLI)
  │
  ▼
Zod validation → NormalizedElement
  │
  ▼
output/normalized/{source}.json
```

### Extracted fields

| Field | Content |
|---|---|
| `description` | 1–3 sentence summary of what the element is |
| `howToPlay` | Numbered step-by-step instructions, or `null` for theory/concepts |
| `variations` | Named variations described inline, with their own short descriptions |
| `tips` | Pedagogical notes, common pitfalls, teacher advice |
| `referencedElements` | Names of other elements mentioned in the text |

The original HTML is preserved unchanged (`htmlContent`). The structured fields augment it under `normalized`.

### Quality assurance: golden test set

A 15-element test set (`src/normalize/__testdata__/golden-set.ts`) covers edge cases across all three sources and both languages. Each entry has a hand-verified `expectedOutput` serving as ground truth. A benchmark runner (`run-benchmark.ts`) compares model outputs against these expectations.

Benchmark results (opencode 1.15.5):

| Model | Overall | Description | howToPlay | Var Recall | Tip Recall |
|-------|---------|-------------|-----------|------------|------------|
| deepseek-v4-pro | 93% | 100% | 100% | 93% | 71% |
| deepseek-v4-flash | 91% | 100% | 100% | 100% | 51% |

### Change detection

Each normalized element stores `contentHash = md5(htmlContent)`. On re-normalization, elements whose hash matches the previous run are preserved unchanged. New or modified elements trigger a fresh LLM call.

### Inline variations → derived sub-elements

Variations described in the parent page with substantial descriptions (>40 chars) are promoted to `derivedElements`. These are clearly marked — they lack dedicated source pages. The graph layer can choose to include or exclude them.

### Cross-source hints

After normalizing all sources, a token-overlap name matcher (`cross-source-matching.ts`) computes `relatedIdentifiers` — elements from different sources that likely refer to the same game/exercise. This is a hint, not a merge. The actual deduplication decision belongs to the graph layer.

### Output

`output/normalized/{source}.json` — all raw fields preserved, augmented with:
- `normalized` (description, howToPlay, variations, tips, referencedElements, contentHash, extractedAt)
- `derivedElements` (candidate sub-elements from inline variations)
- `relatedIdentifiers` (cross-source match hints)

## Layer 2: Knowledge Graph

### Node Types

| Node | What it represents | Example |
|---|---|---|
| `Element` (canonical: false) | A source-backed improv structure | "Freeze Tag" (improwiki) |
| `Element` (canonical: true) | A reconciled element merging all sources | "Freeze Tag" (canonical EN) |
| `Mechanic` | A reusable building block / rule fragment | "freeze signal", "alphabet constraint" |
| `Skill` | A competency trained by elements | "acceptance", "group mind", "character work" |
| `Tag` | A canonical tag (existing flat system) | "warmup", "circle", "beginner" |
| `Source` | Origin website | "improwiki.com", "learnimprov.com" |

### Edge Types

| Edge | From → To | Source | Meaning |
|---|---|---|---|
| `translationOf` | Source DE → Source EN | Scraped | DE/EN translation pair (same page) |
| `translationOf` | Canonical EN → Canonical DE | Derived | Reconciled German translation of reconciled English |
| `sourcedFrom` | Source element → Source | Scraped | Origin of this element |
| `canonicalOf` | Source element → Canonical | Dedup | "I describe this canonical game" |
| `hasTag` | Element → Tag | Scraped + transformed | Element carries this tag |
| `hasMechanic` | Element → Mechanic | LLM extraction + vocabulary | Uses this building block |
| `trainsSkill` | Element → Skill | LLM extraction + vocabulary | Playing develops this skill |

### Derivation Steps

1. **Source element creation**: Every normalized element becomes a source Element node (canonical: false) with `sourcedFrom`, `translationOf` (from translation links), and domain edges (hasMechanic, trainsSkill, hasTag).

2. **Cluster formation**: Connected components from `relatedIdentifiers` (Stage 4 dedup) form element clusters. Translation links also contribute to clusters.

3. **Canonical element creation**: Each cluster produces:
   - One EN canonical (if EN source elements exist) — merged description, mechanics, skills, tags
   - One DE canonical (if DE source elements exist) — merged from DE sources
   - `canonicalOf` edges from each source element to its language-matched canonical
   - `translationOf` between EN↔DE canonicals

4. **Domain edges**: Mechanics, skills, and tags for canonical elements are unions across all cluster sources.

## Layer 2.5: Human QA

Automated extraction will make mistakes. Misidentified mechanics, wrong variation links, missing prerequisites, incorrect energy levels.

### Workflow

1. LLM extraction produces `output/graph-draft.json`
2. Human reviews draft edges and produces `output/graph-overrides.json` — a file containing only corrections: accepted edges, rejected edges, manually added edges
3. Merge: draft + overrides → `output/graph.json`
4. On re-scrape: for unchanged elements, overrides are preserved. Changed or new elements get re-extracted and flagged for review.

The override file is diffable and can be tracked in git. The review interface starts as a flat file, evolvable to a web UI later.

### Review Granularity

Human QA operates at the **edge level** (accept/reject/add individual relationships), not at the element level. An element might have 15 edges, and the reviewer corrects 2 of them. The other 13 survive untouched.

## Layer 3: Application

Built on `output/graph.json`. Does not know about raw sources, scraping, or extraction.

### Use Cases

**Workshop Planner**: Given constraints (duration, player count, skill level, desired skills, theme), traverse the graph to generate a workshop sequence with:
- Energy arc (medium → rising → peak → cool)
- Skill scaffolding (each exercise builds on prerequisites from previous)
- Variety constraints (avoid repeating grouping, mechanic, or energy level back-to-back)
- Fallback alternatives (similarTo edges for "instead of X, try Y")

**Show Set Builder**: Encode show formats as query templates over the graph. Suggest game combinations that fit format constraints. Ensure set list variety.

**Element Browser**: Filter by mechanic, skill, tag, source, difficulty, player count. Navigate variation families. Compare elements across sources.

### Implementation

The application is a separate concern. It could be a CLI tool, a static site, or a web app — the graph is the contract. The interface type is deferred to a detailed application plan.

## Phasing

| Phase | What | Delivers | Status |
|---|---|---|---|
| P1 | Content normalization pipeline | `output/normalized/{source}.json` | ✅ Done |
| P2 | Knowledge graph derivation | `output/graph.json` | ✅ Done |
| P3 | Human QA workflow | `graph-overrides.json` + review CLI | ✅ Done |
| P4 | Application: element browser | Filterable/searchable UI over the graph | → [0003](./0003-application-layer.md) |
| P5 | Application: workshop planner | Constraint-based sequence generation | → [0003](./0003-application-layer.md) |
| P6 | Application: show set builder | Format-aware set list generation | → [0003](./0003-application-layer.md) |

P1–P3 implemented. P4–P6 detailed in [Plan 0003](./0003-application-layer.md). Workshop search revised by [Plan 0004](./0004-workshop-search.md).

> **Note (2026-12)**: P4–P6 (the application layer) was removed again by
> [ADR-0018](../adrs/0018-app-layer-removal.md) — impromat is the application.
> The P2 graph derivation was subsequently removed by
> [ADR-0019](../adrs/0019-one-artifact.md): `improbib.json` is the single
> published artifact and carries the merge confidence directly.

## Data Dependency Graph

```
output/raw/improwiki.json ─┐
output/raw/learnimprov.json ─┤
output/raw/ircwiki.json ────┘
        │
        ▼
output/normalized/improwiki.json ─┐
output/normalized/learnimprov.json ─┤
output/normalized/ircwiki.json ────┘
        │
        ▼
graph-overrides.json ──► output/graph.json
        ▲                       │
        │                       ▼
   Human QA (review CLI)   Application (see 0003)
```

## Open Questions

1. **LLM model**: ~~Local (Ollama) vs API (Claude, GPT)?~~ Resolved: using opencode-go/deepseek-v4-flash via CLI (free on OpenCode Go plan, no additional API keys needed). Pro model kept as benchmark reference.

2. **Derived sub-elements**: ~~Should inline variations be promoted to first-class element nodes?~~ Resolved: promoted to `derivedElements`, clearly marked. Graph layer wires them as `variationOf` edges.

3. **Language handling**: ~~Should mechanics and skills be language-agnostic or language-specific?~~ Resolved: language-agnostic concepts. UI uses EN as source of truth, DE accessible via translation links. See [0003](./0003-application-layer.md).

4. **Graph format**: JSON array of nodes + edges. Could consider JSON-LD or RDF for standards compatibility. Tradeoff: simplicity vs. interoperability.

5. **External sequencing data**: Should the graph also ingest existing workshop curricula or show setlists (from books, blogs, YouTube) to mine sequencing edges? _Deferred to a future phase._

6. **Re-scrape behavior**: ~~How do we handle elements that changed?~~ Resolved: change detection uses `contentHash = md5(htmlContent)`. Unchanged elements keep reviewed edges. Overrides become stale on content mismatch.

## Key Design Principles

- **Raw is immutable**: Original source content is never modified. Normalization and graph derivation are additive.
- **Layers are independent**: Each layer produces a file artifact. Downstream layers can be iterated without re-running upstream.
- **Human QA is a separate artifact**: Review decisions live in their own file. They survive re-scrapes and re-extraction.
- **The graph is the contract**: The application consumes only `graph.json`. Nothing leaks through from sources or scraping.
- **Derived elements are marked**: Any element not backed by its own source page is clearly distinguished from scraped elements.
