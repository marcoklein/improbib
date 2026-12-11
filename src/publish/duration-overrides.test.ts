import { describe, expect, test } from "bun:test";
import {
  decideDurations,
  type DurationOverride,
} from "./duration-overrides";

const HASH = "hash-a";

const base = () => ({
  overrides: [] as DurationOverride[],
  fitDurations: new Map<string, { minutes: number; source: "stated" | "inferred" } | null>(),
  peerCandidates: new Map<string, { minutes: number }>(),
  contentHashes: new Map<string, string | undefined>([["w", HASH]]),
});

describe("decideDurations (the duration cascade, ADR-0023)", () => {
  test("stated wins over every verdict — Quelle gewinnt immer", () => {
    const { published } = decideDurations({
      ...base(),
      fitDurations: new Map([["w", { minutes: 40, source: "stated" }]]),
      peerCandidates: new Map([["w", { minutes: 90 }]]),
      overrides: [{ workId: "w", verdict: "open", at: "2026-12-11" }],
    });
    expect(published.get("w")).toEqual({ minutes: 40, source: "stated" });
  });

  test("correct binds the human span as inferred", () => {
    const { published, stats } = decideDurations({
      ...base(),
      fitDurations: new Map([["w", null]]),
      peerCandidates: new Map([["w", { minutes: 90 }]]),
      overrides: [
        { workId: "w", verdict: "correct", span: [20, 40], at: "2026-12-11" },
      ],
    });
    expect(published.get("w")).toEqual({ minutes: 30, source: "inferred" });
    expect(stats.applied).toBe(1);
  });

  test("confirm freezes the presented span — same effect as correct", () => {
    const { published } = decideDurations({
      ...base(),
      fitDurations: new Map([["w", null]]),
      overrides: [
        { workId: "w", verdict: "confirm", span: [8, 12], at: "2026-12-11" },
      ],
    });
    expect(published.get("w")).toEqual({ minutes: 10, source: "inferred" });
  });

  test("open suppresses the model estimate but not a stated duration", () => {
    const { published } = decideDurations({
      ...base(),
      fitDurations: new Map([["w", { minutes: 30, source: "inferred" }]]),
      overrides: [{ workId: "w", verdict: "open", at: "2026-12-11" }],
    });
    expect(published.get("w")).toBeNull();
  });

  test("the peer estimate flows where nothing human exists", () => {
    const { published } = decideDurations({
      ...base(),
      fitDurations: new Map([["w", null]]),
      peerCandidates: new Map([["w", { minutes: 25 }]]),
    });
    expect(published.get("w")).toEqual({ minutes: 25, source: "inferred" });
  });

  test("an evidence-inferred duration passes through untouched", () => {
    const { published } = decideDurations({
      ...base(),
      fitDurations: new Map([["w", { minutes: 30, source: "inferred" }]]),
    });
    expect(published.get("w")).toEqual({ minutes: 30, source: "inferred" });
  });

  test("nothing to say means no duration", () => {
    const { published } = decideDurations({
      ...base(),
      fitDurations: new Map([["w", null]]),
    });
    expect(published.get("w")).toBeNull();
  });

  test("a stale verdict is skipped and reported, never silently applied", () => {
    const { published, stats } = decideDurations({
      ...base(),
      fitDurations: new Map([["w", null]]),
      peerCandidates: new Map([["w", { minutes: 25 }]]),
      overrides: [
        {
          workId: "w",
          verdict: "correct",
          span: [1, 3],
          contentHash: "old-hash",
          at: "2026-12-11",
        },
      ],
    });
    expect(published.get("w")).toEqual({ minutes: 25, source: "inferred" });
    expect(stats.stale).toBe(1);
    expect(stats.staleDetails).toHaveLength(1);
  });

  test("a verdict without a span is treated as absent", () => {
    const { published } = decideDurations({
      ...base(),
      fitDurations: new Map([["w", null]]),
      peerCandidates: new Map([["w", { minutes: 25 }]]),
      overrides: [{ workId: "w", verdict: "correct", at: "2026-12-11" }],
    });
    expect(published.get("w")).toEqual({ minutes: 25, source: "inferred" });
  });
});
