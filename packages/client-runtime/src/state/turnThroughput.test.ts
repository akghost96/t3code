import {
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  type OrchestrationV2ProviderTurn,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import { deriveAssistantTurnThroughput, deriveThreadThroughputSummary } from "./turnThroughput.ts";

const providerThreadA = ProviderThreadId.make("pt-a");
const providerThreadB = ProviderThreadId.make("pt-b");
const nodeId = NodeId.make("node-1");
const run1 = RunId.make("run-1");
const attempt1 = RunAttemptId.make("attempt-1");

function turn(overrides: Partial<OrchestrationV2ProviderTurn>): OrchestrationV2ProviderTurn {
  return {
    id: ProviderTurnId.make("turn-1"),
    providerThreadId: providerThreadA,
    nodeId,
    runAttemptId: attempt1,
    nativeTurnRef: null,
    ordinal: 1,
    status: "completed",
    startedAt: DateTime.makeUnsafe(1000),
    completedAt: DateTime.makeUnsafe(3000),
    ...overrides,
  };
}

describe("turnThroughput selectors", () => {
  it("merges multi-turn run throughput for an assistant message", () => {
    const turns: OrchestrationV2ProviderTurn[] = [
      turn({
        id: ProviderTurnId.make("turn-1"),
        ordinal: 1,
        throughput: {
          prefillTokens: 2000,
          prefillDurationMs: 1000,
          decodeTokens: 100,
          decodeDurationMs: 2000,
          timingSource: "native",
        },
      }),
      turn({
        id: ProviderTurnId.make("turn-2"),
        ordinal: 2,
        completedAt: DateTime.makeUnsafe(6000),
        throughput: {
          prefillTokens: 4000,
          prefillDurationMs: 1000,
          decodeTokens: 200,
          decodeDurationMs: 2000,
          timingSource: "native",
        },
      }),
    ];

    expect(
      deriveAssistantTurnThroughput({
        providerTurns: turns,
        attempts: [{ id: attempt1, runId: run1 }],
        providerTurnId: ProviderTurnId.make("turn-2"),
        runId: run1,
      }),
    ).toEqual({
      prefillTokens: 6000,
      prefillDurationMs: 2000,
      decodeTokens: 300,
      decodeDurationMs: 4000,
      timingSource: "native",
    });
  });

  it("derives latest turn and session averages scoped to the active provider thread", () => {
    const turns: OrchestrationV2ProviderTurn[] = [
      turn({
        id: ProviderTurnId.make("turn-old"),
        providerThreadId: providerThreadB,
        ordinal: 1,
        completedAt: DateTime.makeUnsafe(9000),
        throughput: {
          prefillTokens: 9000,
          prefillDurationMs: 1000,
          decodeTokens: 900,
          decodeDurationMs: 1000,
          timingSource: "native",
        },
      }),
      turn({
        id: ProviderTurnId.make("turn-a1"),
        providerThreadId: providerThreadA,
        ordinal: 1,
        completedAt: DateTime.makeUnsafe(3000),
        throughput: {
          prefillTokens: 2000,
          prefillDurationMs: 1000,
          decodeTokens: 100,
          decodeDurationMs: 2000,
          timingSource: "native",
        },
      }),
      turn({
        id: ProviderTurnId.make("turn-a2"),
        providerThreadId: providerThreadA,
        ordinal: 2,
        completedAt: DateTime.makeUnsafe(7000),
        throughput: {
          prefillTokens: 4000,
          prefillDurationMs: 2000,
          decodeTokens: 150,
          decodeDurationMs: 1000,
          timingSource: "observed",
        },
      }),
    ];

    expect(deriveThreadThroughputSummary(turns, providerThreadA)).toEqual({
      latest: {
        prefillTokens: 4000,
        prefillDurationMs: 2000,
        decodeTokens: 150,
        decodeDurationMs: 1000,
        timingSource: "observed",
      },
      session: {
        prefillTokens: 6000,
        prefillDurationMs: 3000,
        decodeTokens: 250,
        decodeDurationMs: 3000,
        timingSource: "observed",
      },
      timedTurnCount: 2,
    });
  });
});
