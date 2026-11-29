import type {
  TokenThroughputSource,
  TurnThroughput,
  UsageThroughputTotals,
} from "@t3tools/contracts";

export const EMPTY_USAGE_THROUGHPUT: UsageThroughputTotals = {
  prefillTokens: 0,
  prefillDurationMs: 0,
  decodeTokens: 0,
  decodeDurationMs: 0,
  timedRecords: 0,
};

export interface ThroughputRates {
  readonly prefillTokPerSec: number | null;
  readonly decodeTokPerSec: number | null;
}

export interface MutableUsageThroughput {
  prefillTokens: number;
  prefillDurationMs: number;
  decodeTokens: number;
  decodeDurationMs: number;
  timedRecords: number;
}

export function createMutableUsageThroughput(): MutableUsageThroughput {
  return {
    prefillTokens: 0,
    prefillDurationMs: 0,
    decodeTokens: 0,
    decodeDurationMs: 0,
    timedRecords: 0,
  };
}

function finitePositiveInt(value: number | undefined): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const rounded = Math.round(value);
  return rounded > 0 ? rounded : undefined;
}

export function buildTurnThroughput(input: {
  readonly prefillTokens?: number | undefined;
  readonly prefillDurationMs?: number | undefined;
  readonly decodeTokens?: number | undefined;
  readonly decodeDurationMs?: number | undefined;
  readonly timingSource?: TokenThroughputSource | undefined;
}): TurnThroughput | undefined {
  const prefillTokens = finitePositiveInt(input.prefillTokens);
  const prefillDurationMs = finitePositiveInt(input.prefillDurationMs);
  const hasPrefill = prefillTokens !== undefined && prefillDurationMs !== undefined;

  const decodeTokens = finitePositiveInt(input.decodeTokens);
  const decodeDurationMs = finitePositiveInt(input.decodeDurationMs);
  const hasDecode = decodeTokens !== undefined && decodeDurationMs !== undefined;

  if (!hasPrefill && !hasDecode) return undefined;

  return {
    ...(hasPrefill ? { prefillTokens, prefillDurationMs } : {}),
    ...(hasDecode ? { decodeTokens, decodeDurationMs } : {}),
    ...(input.timingSource !== undefined ? { timingSource: input.timingSource } : {}),
  };
}

export function computeTokensPerSecond(
  tokens: number | undefined,
  durationMs: number | undefined,
): number | null {
  if (
    typeof tokens !== "number" ||
    typeof durationMs !== "number" ||
    !Number.isFinite(tokens) ||
    !Number.isFinite(durationMs) ||
    tokens <= 0 ||
    durationMs <= 0
  ) {
    return null;
  }
  return (tokens * 1000) / durationMs;
}

export function computeThroughputRates(
  throughput: TurnThroughput | UsageThroughputTotals | null | undefined,
): ThroughputRates {
  if (throughput == null) {
    return { prefillTokPerSec: null, decodeTokPerSec: null };
  }
  return {
    prefillTokPerSec: computeTokensPerSecond(
      throughput.prefillTokens,
      throughput.prefillDurationMs,
    ),
    decodeTokPerSec: computeTokensPerSecond(throughput.decodeTokens, throughput.decodeDurationMs),
  };
}

export function mergeTurnThroughputs(
  items: Iterable<TurnThroughput | null | undefined>,
): TurnThroughput | undefined {
  let prefillTokens = 0;
  let prefillDurationMs = 0;
  let decodeTokens = 0;
  let decodeDurationMs = 0;
  let sawNative = false;
  let sawObserved = false;

  for (const item of items) {
    if (item == null) continue;
    const hasPrefill =
      item.prefillTokens !== undefined &&
      item.prefillTokens > 0 &&
      item.prefillDurationMs !== undefined &&
      item.prefillDurationMs > 0;
    const hasDecode =
      item.decodeTokens !== undefined &&
      item.decodeTokens > 0 &&
      item.decodeDurationMs !== undefined &&
      item.decodeDurationMs > 0;
    if (!hasPrefill && !hasDecode) continue;

    if (hasPrefill) {
      prefillTokens += item.prefillTokens!;
      prefillDurationMs += item.prefillDurationMs!;
    }
    if (hasDecode) {
      decodeTokens += item.decodeTokens!;
      decodeDurationMs += item.decodeDurationMs!;
    }
    if (item.timingSource === "native") sawNative = true;
    else if (item.timingSource === "observed") sawObserved = true;
  }

  return buildTurnThroughput({
    prefillTokens,
    prefillDurationMs,
    decodeTokens,
    decodeDurationMs,
    timingSource: sawObserved ? "observed" : sawNative ? "native" : undefined,
  });
}

export function addTurnThroughputToUsage(
  target: MutableUsageThroughput,
  throughput: TurnThroughput,
): boolean {
  const hasPrefill =
    throughput.prefillTokens !== undefined &&
    throughput.prefillTokens > 0 &&
    throughput.prefillDurationMs !== undefined &&
    throughput.prefillDurationMs > 0;
  const hasDecode =
    throughput.decodeTokens !== undefined &&
    throughput.decodeTokens > 0 &&
    throughput.decodeDurationMs !== undefined &&
    throughput.decodeDurationMs > 0;
  if (!hasPrefill && !hasDecode) return false;

  if (hasPrefill) {
    target.prefillTokens += throughput.prefillTokens!;
    target.prefillDurationMs += throughput.prefillDurationMs!;
  }
  if (hasDecode) {
    target.decodeTokens += throughput.decodeTokens!;
    target.decodeDurationMs += throughput.decodeDurationMs!;
  }
  target.timedRecords += 1;
  return true;
}

export function addUsageThroughput(
  target: MutableUsageThroughput,
  source: UsageThroughputTotals | undefined,
): void {
  if (source === undefined || source.timedRecords === 0) return;
  if (source.prefillTokens > 0 && source.prefillDurationMs > 0) {
    target.prefillTokens += source.prefillTokens;
    target.prefillDurationMs += source.prefillDurationMs;
  }
  if (source.decodeTokens > 0 && source.decodeDurationMs > 0) {
    target.decodeTokens += source.decodeTokens;
    target.decodeDurationMs += source.decodeDurationMs;
  }
  target.timedRecords += source.timedRecords;
}

export function snapshotUsageThroughput(source: MutableUsageThroughput): UsageThroughputTotals {
  if (source.timedRecords === 0) return EMPTY_USAGE_THROUGHPUT;
  return {
    prefillTokens: source.prefillTokens,
    prefillDurationMs: source.prefillDurationMs,
    decodeTokens: source.decodeTokens,
    decodeDurationMs: source.decodeDurationMs,
    timedRecords: source.timedRecords,
  };
}

const RATE_SUFFIXES = ["K", "M", "B"] as const;

function trimRate(value: number): string {
  const abs = Math.abs(value);
  const digits = abs >= 100 ? 0 : abs >= 10 ? 1 : 2;
  return value.toFixed(digits).replace(/\.0+$/, "");
}

function formatTokensPerSecondNumber(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return "0";
  if (rate < 0.1) return "<0.1";
  if (rate < 10) return rate.toFixed(1);
  if (rate < 100) return rate.toFixed(1).replace(/\.0$/, "");
  if (rate < 1_000) return String(Math.round(rate));

  let scaled = rate / 1_000;
  let unit = 0;
  while (Number(trimRate(scaled)) >= 1_000 && unit < RATE_SUFFIXES.length - 1) {
    scaled /= 1_000;
    unit += 1;
  }
  return `${trimRate(scaled)}${RATE_SUFFIXES[unit]}`;
}

export function formatTokensPerSecond(rate: number): string {
  return `${formatTokensPerSecondNumber(rate)} tok/s`;
}
