import { describe, expect, test } from "bun:test";
import {
  estimatePeerDurations,
  MIN_NEIGHBOURS_PUBLISH,
  NEIGHBOUR_COUNT,
  type PeerRow,
} from "./duration-peers";

const row = (id: string, over: Partial<PeerRow> = {}): PeerRow => ({
  workId: id,
  name: id,
  kind: "exercise",
  translationId: null,
  skills: [],
  mechanicsTokens: [],
  stepsCount: 5,
  difficulty: null,
  usage: [],
  durationMinutes: null,
  ...over,
});

describe("estimatePeerDurations", () => {
  test("estimates only playable, step-bearing works without a duration", () => {
    const rows = [
      row("a", { durationMinutes: 10 }),
      row("b", { durationMinutes: 20 }),
      row("c", { durationMinutes: 30 }),
      row("target", { skills: ["attention"] }),
      row("concept-target", { kind: "concept" }),
      row("steps-target", { stepsCount: 0 }),
    ];
    const estimates = estimatePeerDurations(rows);
    expect(estimates.has("target")).toBe(true);
    expect(estimates.has("concept-target")).toBe(false);
    expect(estimates.has("steps-target")).toBe(false);
    expect(estimates.has("a")).toBe(false);
  });

  test("the pool only holds labelled, playable works", () => {
    const rows = [
      row("a", { durationMinutes: 10 }),
      row("b", { durationMinutes: 20 }),
      row("c", { durationMinutes: 30 }),
      row("unlabelled-concept", { kind: "concept", durationMinutes: 99 }),
      row("target", {}),
    ];
    expect(estimatePeerDurations(rows).get("target")?.minutes).toBe(20);
  });

  test("neighbours share the kind", () => {
    const rows = [
      row("a", { durationMinutes: 10 }),
      row("b", { durationMinutes: 20 }),
      row("c", { durationMinutes: 30 }),
      row("fmt", { kind: "format", durationMinutes: 90 }),
      row("target", {}),
    ];
    expect(estimatePeerDurations(rows).get("target")?.minutes).toBe(20);
  });

  test("translation twins never vouch for their family", () => {
    const rows = [
      row("de", { name: "Der Mord", translationId: "t1", durationMinutes: 40 }),
      row("en", { name: "The Murder", translationId: "t1", durationMinutes: 40 }),
      row("a", { durationMinutes: 10 }),
      row("b", { durationMinutes: 12 }),
      row("c", { durationMinutes: 14 }),
      row("target", { name: "Der Mord", translationId: "t1" }),
    ];
    const estimate = estimatePeerDurations(rows).get("target")!;
    expect(estimate.minutes).toBe(12);
    expect(
      estimate.neighbors.every((n) => n.workId !== "de" && n.workId !== "en"),
    ).toBe(true);
  });

  test("closer neighbours outweigh farther ones", () => {
    const rows = [
      row("a", { skills: ["attention"], durationMinutes: 10 }),
      row("b", { skills: ["attention"], durationMinutes: 10 }),
      row("c", { skills: ["attention"], durationMinutes: 10 }),
      row("far", { skills: ["musicality"], durationMinutes: 90 }),
      row("target", { skills: ["attention"] }),
    ];
    expect(estimatePeerDurations(rows).get("target")?.minutes).toBe(10);
  });

  test("reports the quartile span and the closest neighbours", () => {
    const rows = [
      row("a", { durationMinutes: 10 }),
      row("b", { durationMinutes: 20 }),
      row("c", { durationMinutes: 30 }),
      row("target", {}),
    ];
    const estimate = estimatePeerDurations(rows).get("target")!;
    expect([estimate.min, estimate.max]).toEqual([15, 25]);
    expect(estimate.neighborCount).toBe(3);
    expect(estimate.neighbors).toHaveLength(3);
  });

  test("caps the neighbourhood", () => {
    const rows = [row("target", {})];
    for (let i = 0; i < NEIGHBOUR_COUNT + 5; i++) {
      rows.push(row(`n${i}`, { durationMinutes: 10 }));
    }
    expect(estimatePeerDurations(rows).get("target")?.neighborCount).toBe(
      NEIGHBOUR_COUNT,
    );
  });

  test("no same-kind pool means no estimate", () => {
    const rows = [
      row("target", { kind: "format" }),
      row("only-exercise", { durationMinutes: 10 }),
    ];
    expect(estimatePeerDurations(rows).has("target")).toBe(false);
  });

  test("thin neighbourhoods stay below the publish gate", () => {
    const rows = [
      row("a", { durationMinutes: 10 }),
      row("b", { durationMinutes: 12 }),
      row("target", {}),
    ];
    const estimate = estimatePeerDurations(rows).get("target")!;
    expect(estimate.neighborCount).toBeLessThan(MIN_NEIGHBOURS_PUBLISH);
  });
});
