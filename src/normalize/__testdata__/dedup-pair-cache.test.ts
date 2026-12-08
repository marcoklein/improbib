import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NormalizedElement } from "../normalized-schema";
import { applySeparateVeto } from "../element-dedup";
import {
  createPairCache,
  loadPairCache,
  pairFingerprint,
  pairKey,
  recordPairVerdict,
  resolvePairVerdict,
  savePairCache,
} from "../dedup-pair-cache";

function element(overrides: {
  identifier: string;
  name?: string;
  description?: string;
  mechanics?: string[];
  skills?: string[];
}): NormalizedElement {
  return {
    identifier: overrides.identifier,
    name: overrides.name ?? "Conducted Story",
    url: "https://example.com/conducted-story",
    sourceName: "learnimprov",
    languageCode: "en",
    tags: [],
    htmlContent: "",
    normalized: {
      summary: "A summary that the matcher prompt never sees.",
      description:
        overrides.description ?? "A conductor points at players who continue one story.",
      howToPlay: null,
      variations: [],
      tips: [],
      referencedElements: [],
      mechanics: (overrides.mechanics ?? ["conduction"]).map((name) => ({
        name,
      })),
      skills: overrides.skills ?? [],
      practical: {},
      contentHash: "hash",
      extractedAt: "2026-12-08T00:00:00.000Z",
      normalizedBy: "contract",
    },
    derivedElements: [],
    relatedIdentifiers: [],
  } as NormalizedElement;
}

describe("pairKey", () => {
  test("is order independent", () => {
    expect(pairKey("b", "a")).toBe(pairKey("a", "b"));
    expect(pairKey("a", "b")).toBe("a|b");
  });
});

describe("pairFingerprint", () => {
  test("covers exactly the matcher prompt inputs", () => {
    const base = element({ identifier: "a" });
    expect(pairFingerprint(element({ identifier: "a" }))).toBe(
      pairFingerprint(base)
    );

    // Content the matcher sees changes the fingerprint.
    expect(
      pairFingerprint(element({ identifier: "a", description: "changed" }))
    ).not.toBe(pairFingerprint(base));
    expect(
      pairFingerprint(element({ identifier: "a", name: "Other Name" }))
    ).not.toBe(pairFingerprint(base));
    expect(
      pairFingerprint(element({ identifier: "a", mechanics: ["mirror"] }))
    ).not.toBe(pairFingerprint(base));
    expect(
      pairFingerprint(element({ identifier: "a", skills: ["listening"] }))
    ).not.toBe(pairFingerprint(base));

    // Content the matcher never sees does not.
    const retagged = {
      ...base,
      tags: ["Warm-Up"],
      normalized: { ...base.normalized, summary: "another summary" },
    } as NormalizedElement;
    expect(pairFingerprint(retagged)).toBe(pairFingerprint(base));
  });
});

describe("pair verdict cache", () => {
  const fp = (id: string) => pairFingerprint(element({ identifier: id }));

  test("records and resolves a verdict regardless of argument order", () => {
    const cache = createPairCache("model-a");
    recordPairVerdict(cache, "b", "a", fp("b"), fp("a"), 0.9, "model-a");
    expect(resolvePairVerdict(cache, "a", "b", fp("a"), fp("b"))).toBe(0.9);
    expect(resolvePairVerdict(cache, "b", "a", fp("b"), fp("a"))).toBe(0.9);
  });

  test("returns null when the pair was never scored", () => {
    const cache = createPairCache("model-a");
    recordPairVerdict(cache, "a", "b", fp("a"), fp("b"), 0.9, "model-a");
    expect(resolvePairVerdict(cache, "a", "c", fp("a"), fp("c"))).toBeNull();
  });

  test("a content change invalidates the verdict", () => {
    const cache = createPairCache("model-a");
    recordPairVerdict(cache, "a", "b", fp("a"), fp("b"), 0.9, "model-a");
    const changedB = pairFingerprint(
      element({ identifier: "b", description: "the page was rewritten" })
    );
    expect(resolvePairVerdict(cache, "a", "b", fp("a"), changedB)).toBeNull();
  });

  test("a negative verdict is a verdict, not a miss", () => {
    const cache = createPairCache("model-a");
    recordPairVerdict(cache, "a", "b", fp("a"), fp("b"), 0, "model-a");
    expect(resolvePairVerdict(cache, "a", "b", fp("a"), fp("b"))).toBe(0);
  });

  test("a model chain change voids all stored verdicts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dedup-pair-cache-"));
    const filePath = join(dir, ".dedup-pairs.json");

    const first = createPairCache("model-a");
    recordPairVerdict(first, "a", "b", fp("a"), fp("b"), 0.9, "model-a");
    await savePairCache(filePath, first);

    const sameChain = await loadPairCache(filePath, "model-a");
    expect(sameChain.entries.size).toBe(1);
    expect(
      resolvePairVerdict(sameChain, "a", "b", fp("a"), fp("b"))
    ).toBe(0.9);

    const otherChain = await loadPairCache(filePath, "model-b");
    expect(otherChain.entries.size).toBe(0);
    expect(
      resolvePairVerdict(otherChain, "a", "b", fp("a"), fp("b"))
    ).toBeNull();
  });

  test("a missing or corrupt cache file starts empty", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dedup-pair-cache-"));
    const missing = join(dir, "nope.json");
    expect((await loadPairCache(missing, "model-a")).entries.size).toBe(0);

    const corrupt = join(dir, "corrupt.json");
    await Bun.write(corrupt, "{not json");
    expect((await loadPairCache(corrupt, "model-a")).entries.size).toBe(0);
  });
});

describe("applySeparateVeto", () => {
  test("removes vetoed pairs in both directions and counts them", () => {
    const related = new Map<string, { identifier: string; confidence: number }[]>([
      ["a", [{ identifier: "b", confidence: 0.9 }, { identifier: "c", confidence: 0.8 }]],
      ["b", [{ identifier: "a", confidence: 0.9 }]],
      ["c", [{ identifier: "a", confidence: 0.8 }]],
    ]);
    const veto = new Set([pairKey("a", "b")]);

    const removed = applySeparateVeto(related, veto);

    expect(removed).toBe(2);
    expect(related.get("a")!).toEqual([{ identifier: "c", confidence: 0.8 }]);
    expect(related.get("b")!).toEqual([]);
    expect(related.get("c")!).toEqual([{ identifier: "a", confidence: 0.8 }]);
  });

  test("is a no-op without vetoes", () => {
    const related = new Map<string, { identifier: string; confidence: number }[]>([
      ["a", [{ identifier: "b", confidence: 0.9 }]],
    ]);
    expect(applySeparateVeto(related, new Set())).toBe(0);
    expect(related.get("a")!).toHaveLength(1);
  });
});
