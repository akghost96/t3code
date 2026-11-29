import { describe, expect, it } from "vite-plus/test";
import {
  addTurnThroughputToUsage,
  buildTurnThroughput,
  computeThroughputRates,
  computeTokensPerSecond,
  createMutableUsageThroughput,
  formatTokensPerSecond,
  mergeTurnThroughputs,
  snapshotUsageThroughput,
} from "./tokenThroughput.ts";

describe("tokenThroughput", () => {
  it("computes prefill and decode tokens/sec and guards invalid denominators", () => {
    expect(computeTokensPerSecond(1200, 500)).toBe(2400);
    expect(computeTokensPerSecond(0, 500)).toBeNull();
    expect(computeTokensPerSecond(500, 0)).toBeNull();
    expect(computeTokensPerSecond(500, -10)).toBeNull();
    expect(computeTokensPerSecond(undefined, 500)).toBeNull();

    const rates = computeThroughputRates({
      prefillTokens: 2000,
      prefillDurationMs: 1000,
      decodeTokens: 150,
      decodeDurationMs: 2500,
      timingSource: "native",
    });
    expect(rates).toEqual({ prefillTokPerSec: 2000, decodeTokPerSec: 60 });
  });

  it("drops incomplete prefill/decode halves without skewing merged averages", () => {
    const prefillOnly = buildTurnThroughput({
      prefillTokens: 1000,
      prefillDurationMs: 500,
      decodeTokens: 10,
      decodeDurationMs: 0,
      timingSource: "native",
    });
    expect(prefillOnly).toEqual({
      prefillTokens: 1000,
      prefillDurationMs: 500,
      timingSource: "native",
    });

    const decodeOnly = buildTurnThroughput({
      prefillTokens: 500,
      prefillDurationMs: undefined,
      decodeTokens: 200,
      decodeDurationMs: 2000,
      timingSource: "observed",
    });
    expect(decodeOnly).toEqual({
      decodeTokens: 200,
      decodeDurationMs: 2000,
      timingSource: "observed",
    });

    const merged = mergeTurnThroughputs([prefillOnly, decodeOnly]);
    expect(merged).toEqual({
      prefillTokens: 1000,
      prefillDurationMs: 500,
      decodeTokens: 200,
      decodeDurationMs: 2000,
      timingSource: "observed",
    });
  });

  it("accumulates usage throughput totals accurately", () => {
    const acc = createMutableUsageThroughput();
    expect(
      addTurnThroughputToUsage(acc, {
        prefillTokens: 4000,
        prefillDurationMs: 2000,
        decodeTokens: 200,
        decodeDurationMs: 4000,
      }),
    ).toBe(true);
    expect(
      addTurnThroughputToUsage(acc, {
        prefillTokens: 2000,
        prefillDurationMs: 500,
        decodeTokens: 100,
        decodeDurationMs: 1000,
      }),
    ).toBe(true);
    const snapshot = snapshotUsageThroughput(acc);
    expect(snapshot).toEqual({
      prefillTokens: 6000,
      prefillDurationMs: 2500,
      decodeTokens: 300,
      decodeDurationMs: 5000,
      timedRecords: 2,
    });
    expect(computeThroughputRates(snapshot)).toEqual({
      prefillTokPerSec: 2400,
      decodeTokPerSec: 60,
    });
  });

  it("formats token rates cleanly across magnitudes", () => {
    expect(formatTokensPerSecond(0.05)).toBe("<0.1 tok/s");
    expect(formatTokensPerSecond(8.44)).toBe("8.4 tok/s");
    expect(formatTokensPerSecond(64)).toBe("64 tok/s");
    expect(formatTokensPerSecond(64.26)).toBe("64.3 tok/s");
    expect(formatTokensPerSecond(248.6)).toBe("249 tok/s");
    expect(formatTokensPerSecond(1450)).toBe("1.45K tok/s");
    expect(formatTokensPerSecond(12_400)).toBe("12.4K tok/s");
  });
});
