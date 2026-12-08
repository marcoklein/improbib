import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendCuratedMerge,
  appendSeparate,
  isCuratedGroupCovering,
  pendingMergeWorks,
  workMergesPath,
  type WorkMergeDecisionEntry,
} from "../work-merge-decisions";

const previousWorkMergesPath = process.env.WORK_MERGES_PATH;

async function tmpFile(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "work-merge-decisions-"));
  const filePath = join(dir, "work-merges.json");
  const base = {
    note: "Reviewed merge decisions. Curated entries bind the matcher (ADR-0020).",
    reviewedAt: "2026-12-08",
    merges: [
      {
        ids: ["c9c3", "70b7"],
        names: ["Family Dinner", "Ding Dong"],
        languageCode: "en",
        confidence: 0.95,
        method: "identical-content",
        reason: "same page, renamed",
        decidedBy: "review",
      },
    ],
    variants: [{ ids: ["a1"], names: ["Alien, Tiger, Cow Elimination"] }],
    separate: [
      {
        ids: ["d1", "d2", "d3"],
        names: ["Conducted Story-Die", "Conducted Story-Show", "Conducted Story-Back"],
        languageCode: "en",
        confidence: 0.7,
        reason: "variation pages, not members",
        decidedBy: "review",
      },
    ],
  };
  await Bun.write(filePath, JSON.stringify(base, null, 2) + "\n");
  return filePath;
}

function entry(ids: string[], overrides?: Partial<WorkMergeDecisionEntry>): WorkMergeDecisionEntry {
  return {
    ids,
    names: ids,
    languageCode: "en",
    confidence: 0.95,
    method: "review-confirm",
    reason: "test",
    decidedBy: "review",
    ...overrides,
  };
}

describe("workMergesPath", () => {
  test("honors WORK_MERGES_PATH", () => {
    process.env.WORK_MERGES_PATH = "/tmp/somewhere/work-merges.json";
    expect(workMergesPath()).toBe("/tmp/somewhere/work-merges.json");
    delete process.env.WORK_MERGES_PATH;
  });
});

describe("appendCuratedMerge", () => {
  test("appends a new group and preserves every other top-level key", async () => {
    const filePath = await tmpFile();
    const result = await appendCuratedMerge(filePath, entry(["x1", "x2"]));
    expect(result.status).toBe("appended");

    const data = await Bun.file(filePath).json();
    expect(data.merges).toHaveLength(2);
    expect(data.note).toContain("ADR-0020");
    expect(data.reviewedAt).toBe("2026-12-08");
    expect(data.variants).toHaveLength(1);
    expect(data.separate).toHaveLength(1);
    expect(data.merges[1].ids).toEqual(["x1", "x2"]);
  });

  test("deduplicates ids and sorts them", async () => {
    const filePath = await tmpFile();
    await appendCuratedMerge(filePath, entry(["b", "a", "b"]));
    const data = await Bun.file(filePath).json();
    expect(data.merges[1].ids).toEqual(["a", "b"]);
  });

  test("reports covered when an existing group already holds the ids", async () => {
    const filePath = await tmpFile();
    const exact = await appendCuratedMerge(filePath, entry(["c9c3", "70b7"]));
    expect(exact.status).toBe("covered");
    expect(exact.existing?.names).toEqual(["Family Dinner", "Ding Dong"]);

    const superset = await appendCuratedMerge(filePath, entry(["c9c3"]));
    expect(superset.status).toBe("covered");
  });

  test("warns when the new group partially overlaps an existing one", async () => {
    const filePath = await tmpFile();
    const warnings: string[] = [];
    const originalWarn = console.warn;
    console.warn = (msg: string) => warnings.push(String(msg));
    try {
      // ["c9c3", "70b7"] exists; adding a group that shares only one id
      // with it is a partial overlap.
      const result = await appendCuratedMerge(
        filePath,
        entry(["70b7", "new-id"])
      );
      expect(result.status).toBe("appended");
    } finally {
      console.warn = originalWarn;
    }
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("partially overlaps");
  });
});

describe("appendSeparate", () => {
  test("appends a sorted pair", async () => {
    const filePath = await tmpFile();
    const result = await appendSeparate(filePath, entry(["z", "y"], {
      confidence: 0.7,
      method: "review-separate",
    }));
    expect(result.status).toBe("appended");
    const data = await Bun.file(filePath).json();
    expect(data.separate).toHaveLength(2);
    expect(data.separate[1].ids).toEqual(["y", "z"]);
  });

  test("reports covered when the pair sits inside a multi-id entry", async () => {
    const filePath = await tmpFile();
    const result = await appendSeparate(filePath, entry(["d2", "d1"]));
    expect(result.status).toBe("covered");
    const data = await Bun.file(filePath).json();
    expect(data.separate).toHaveLength(1);
  });

  test("rejects a single id", async () => {
    const filePath = await tmpFile();
    await expect(appendSeparate(filePath, entry(["only"]))).rejects.toThrow(
      "two element ids"
    );
  });
});

describe("pendingMergeWorks", () => {
  const work = (id: string, memberIds: string[], mergeConfidence: number | null) => ({
    id,
    name: id,
    languageCode: "en",
    memberIds,
    mergeConfidence: mergeConfidence,
  });

  test("lists machine-only merged works, weakest first", () => {
    const works = [
      work("w1", ["a", "b"], 0.9),
      work("w2", ["c"], null),
      work("w3", ["d", "e"], 0.85),
      work("w4", ["f", "g"], 0.95),
    ];
    const groups = [{ ids: ["a", "b"] }];
    const pending = pendingMergeWorks(works, groups);
    expect(pending.map((p) => p.workId)).toEqual(["w3", "w4"]);
  });

  test("a work spanning two curated groups is pending", () => {
    // The machine chained members across two review decisions — a human
    // should look at that, even though every member is curated somewhere.
    const works = [work("w1", ["a", "b", "c"], 0.86)];
    const groups = [{ ids: ["a", "b"] }, { ids: ["c", "z"] }];
    const pending = pendingMergeWorks(works, groups);
    expect(pending).toHaveLength(1);
  });

  test("isCuratedGroupCovering ignores empty groups", () => {
    expect(isCuratedGroupCovering(["a"], [{ ids: [] }])).toBe(false);
  });
});

process.env.WORK_MERGES_PATH = previousWorkMergesPath;
