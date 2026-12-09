import { describe, expect, it } from "bun:test";
import {
  derivePlayerCount,
  extractedRange,
  statedRange,
} from "./player-count";

describe("statedRange", () => {
  it("parses the infobox bounds", () => {
    expect(statedRange({ playerCountMin: 4, playerCountMax: 6 })).toEqual({
      min: 4,
      max: 6,
    });
  });

  it("drops a range with an unusable bound", () => {
    expect(statedRange({ playerCountMin: 2, playerCountMax: 0 })).toBeUndefined();
    expect(statedRange({ playerCountMin: 1.5, playerCountMax: 4 })).toBeUndefined();
    expect(statedRange({ playerCountMin: 0, playerCountMax: 4 })).toBeUndefined();
    expect(statedRange({})).toBeUndefined();
  });

  it("drops an inverted range instead of repairing it", () => {
    expect(statedRange({ playerCountMin: 6, playerCountMax: 4 })).toBeUndefined();
  });
});

describe("extractedRange", () => {
  it("keeps a lone lower bound, like 'ab 2 Spielern'", () => {
    expect(extractedRange({ min: 2 })).toEqual({ min: 2, max: null });
  });

  it("keeps a full range", () => {
    expect(extractedRange({ min: 3, max: 8 })).toEqual({ min: 3, max: 8 });
  });

  it("drops unusable bounds, keeping the healthy one", () => {
    // The extraction writes min and max independently: a nonsense bound
    // ("0 players") costs only itself, while the stated range — written as a
    // pair by the parser — dies with it.
    expect(extractedRange({ min: 0, max: 4 })).toEqual({ min: null, max: 4 });
    expect(extractedRange({ min: 2.5 })).toBeUndefined();
    expect(extractedRange({ min: 8, max: 3 })).toBeUndefined();
    expect(extractedRange({})).toBeUndefined();
  });
});

describe("derivePlayerCount", () => {
  it("prefers a stated range over an extraction", () => {
    expect(
      derivePlayerCount({
        statedRanges: [undefined, { min: 2, max: 4 }],
        groupSize: { min: 10, max: 12 },
      })
    ).toEqual({ min: 2, max: 4, source: "stated" });
  });

  it("takes the first stated range, canonical member first", () => {
    expect(
      derivePlayerCount({
        statedRanges: [{ min: 2, max: 4 }, { min: 6, max: 8 }],
        groupSize: {},
      })
    ).toEqual({ min: 2, max: 4, source: "stated" });
  });

  it("publishes the canonical extraction as inferred", () => {
    expect(
      derivePlayerCount({ statedRanges: [undefined], groupSize: { min: 3 } })
    ).toEqual({ min: 3, max: null, source: "inferred" });
  });

  it("returns null when nothing names a range", () => {
    expect(derivePlayerCount({ statedRanges: [], groupSize: {} })).toBeNull();
    expect(
      derivePlayerCount({ statedRanges: [undefined], groupSize: { min: 0 } })
    ).toBeNull();
  });
});
