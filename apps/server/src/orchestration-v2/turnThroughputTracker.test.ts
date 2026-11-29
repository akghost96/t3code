import {
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProviderTurn,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import { makeTurnThroughputTracker } from "./turnThroughputTracker.ts";

const driver = ProviderDriverKind.make("codex");
const threadId = ThreadId.make("thread-1");
const runId = RunId.make("run-1");
const attemptId = RunAttemptId.make("attempt-1");
const nodeId = NodeId.make("node-1");
const providerThreadId = ProviderThreadId.make("pt-1");
const providerTurnId = ProviderTurnId.make("turn-1");

function makeTurn(
  overrides: Partial<OrchestrationV2ProviderTurn> = {},
): OrchestrationV2ProviderTurn {
  return {
    id: providerTurnId,
    providerThreadId,
    nodeId,
    runAttemptId: attemptId,
    nativeTurnRef: null,
    ordinal: 1,
    status: "running",
    startedAt: DateTime.makeUnsafe(1000),
    completedAt: null,
    ...overrides,
  };
}

describe("turnThroughputTracker", () => {
  it("excludes tool execution pauses from observed prefill and decode timing", () => {
    const tracker = makeTurnThroughputTracker();

    // t=1000: turn starts
    tracker.observe({ type: "provider_turn.updated", driver, providerTurn: makeTurn() }, 1000);

    // t=2000: first reasoning token (segment 1 prefill = 1000ms)
    tracker.observe(
      {
        type: "turn_item.updated",
        driver,
        turnItem: {
          id: TurnItemId.make("reason-1"),
          threadId,
          runId,
          nodeId,
          providerThreadId,
          providerTurnId,
          nativeItemRef: null,
          parentItemId: null,
          title: null,
          ordinal: 1,
          status: "running",
          startedAt: DateTime.makeUnsafe(2000),
          completedAt: null,
          updatedAt: DateTime.makeUnsafe(2000),
          type: "reasoning",
          text: "Checking files",
          streaming: true,
        },
      },
      2000,
    );

    // t=2500: reasoning grows (segment 1 decode = 500ms)
    tracker.observe(
      {
        type: "turn_item.updated",
        driver,
        turnItem: {
          id: TurnItemId.make("reason-1"),
          threadId,
          runId,
          nodeId,
          providerThreadId,
          providerTurnId,
          nativeItemRef: null,
          parentItemId: null,
          title: null,
          ordinal: 1,
          status: "completed",
          startedAt: DateTime.makeUnsafe(2000),
          completedAt: DateTime.makeUnsafe(2500),
          updatedAt: DateTime.makeUnsafe(2500),
          type: "reasoning",
          text: "Checking files in workspace",
          streaming: false,
        },
      },
      2500,
    );

    // t=2600..7600: 5-second command execution (excluded from throughput!)
    const toolId = TurnItemId.make("cmd-1");
    tracker.observe(
      {
        type: "turn_item.updated",
        driver,
        turnItem: {
          id: toolId,
          threadId,
          runId,
          nodeId,
          providerThreadId,
          providerTurnId,
          nativeItemRef: null,
          parentItemId: null,
          title: "Run tests",
          ordinal: 2,
          status: "running",
          startedAt: DateTime.makeUnsafe(2600),
          completedAt: null,
          updatedAt: DateTime.makeUnsafe(2600),
          type: "command_execution",
          input: "pnpm test",
        },
      },
      2600,
    );
    tracker.observe(
      {
        type: "turn_item.updated",
        driver,
        turnItem: {
          id: toolId,
          threadId,
          runId,
          nodeId,
          providerThreadId,
          providerTurnId,
          nativeItemRef: null,
          parentItemId: null,
          title: "Run tests",
          ordinal: 2,
          status: "completed",
          startedAt: DateTime.makeUnsafe(2600),
          completedAt: DateTime.makeUnsafe(7600),
          updatedAt: DateTime.makeUnsafe(7600),
          type: "command_execution",
          input: "pnpm test",
          exitCode: 0,
          output: "ok",
        },
      },
      7600,
    );

    // t=8100: segment 2 first assistant delta (segment 2 prefill = 500ms)
    const msgId = MessageId.make("msg-1");
    tracker.observe(
      {
        type: "turn_item.updated",
        driver,
        turnItem: {
          id: TurnItemId.make("ans-1"),
          threadId,
          runId,
          nodeId,
          providerThreadId,
          providerTurnId,
          nativeItemRef: null,
          parentItemId: null,
          title: null,
          ordinal: 3,
          status: "running",
          startedAt: DateTime.makeUnsafe(8100),
          completedAt: null,
          updatedAt: DateTime.makeUnsafe(8100),
          type: "assistant_message",
          messageId: msgId,
          text: "All ",
          streaming: true,
        },
      },
      8100,
    );
    // t=9600: segment 2 completes (segment 2 decode = 1500ms)
    tracker.observe(
      {
        type: "turn_item.updated",
        driver,
        turnItem: {
          id: TurnItemId.make("ans-1"),
          threadId,
          runId,
          nodeId,
          providerThreadId,
          providerTurnId,
          nativeItemRef: null,
          parentItemId: null,
          title: null,
          ordinal: 3,
          status: "completed",
          startedAt: DateTime.makeUnsafe(8100),
          completedAt: DateTime.makeUnsafe(9600),
          updatedAt: DateTime.makeUnsafe(9600),
          type: "assistant_message",
          messageId: msgId,
          text: "All tests passed.",
          streaming: false,
        },
      },
      9600,
    );

    const terminal = tracker.observe(
      {
        type: "provider_turn.updated",
        driver,
        providerTurn: makeTurn({
          status: "completed",
          completedAt: DateTime.makeUnsafe(9700),
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            inputTokens: 3000,
            outputTokens: 200,
            hasSubagents: false,
          },
        }),
      },
      9700,
    );

    expect(terminal.type).toBe("provider_turn.updated");
    if (terminal.type === "provider_turn.updated") {
      expect(terminal.providerTurn.throughput).toEqual({
        prefillTokens: 3000,
        prefillDurationMs: 1500,
        decodeTokens: 200,
        decodeDurationMs: 2000,
        timingSource: "observed",
      });
    }
  });

  it("preserves native adapter throughput and backfills only a missing half", () => {
    const tracker = makeTurnThroughputTracker();
    tracker.observe({ type: "provider_turn.updated", driver, providerTurn: makeTurn() }, 1000);
    tracker.observe(
      {
        type: "message.updated",
        driver,
        message: {
          id: MessageId.make("m-1"),
          threadId,
          runId,
          nodeId,
          createdBy: "agent",
          creationSource: "provider",
          role: "assistant",
          text: "Hello",
          attachments: [],
          streaming: true,
          createdAt: DateTime.makeUnsafe(1400),
          updatedAt: DateTime.makeUnsafe(1400),
        },
      },
      1400,
    );
    tracker.observe(
      {
        type: "message.updated",
        driver,
        message: {
          id: MessageId.make("m-1"),
          threadId,
          runId,
          nodeId,
          createdBy: "agent",
          creationSource: "provider",
          role: "assistant",
          text: "Hello world!",
          attachments: [],
          streaming: false,
          createdAt: DateTime.makeUnsafe(1400),
          updatedAt: DateTime.makeUnsafe(2400),
        },
      },
      2400,
    );

    const terminal = tracker.observe(
      {
        type: "provider_turn.updated",
        driver,
        providerTurn: makeTurn({
          status: "completed",
          completedAt: DateTime.makeUnsafe(2450),
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            inputTokens: 1600,
            outputTokens: 80,
            hasSubagents: false,
          },
          throughput: {
            prefillTokens: 1600,
            prefillDurationMs: 320,
            timingSource: "native",
          },
        }),
      },
      2450,
    );

    expect(terminal.type).toBe("provider_turn.updated");
    if (terminal.type === "provider_turn.updated") {
      expect(terminal.providerTurn.throughput).toEqual({
        prefillTokens: 1600,
        prefillDurationMs: 320,
        decodeTokens: 80,
        decodeDurationMs: 1000,
        timingSource: "native",
      });
    }
  });

  it("falls back to providerThread contextUsage deltas when turnTokenUsage is unavailable", () => {
    const tracker = makeTurnThroughputTracker({
      providerThreadId,
      contextUsage: {
        usedTokens: 1000,
        inputTokens: 800,
        outputTokens: 200,
      },
    });
    tracker.observe({ type: "provider_turn.updated", driver, providerTurn: makeTurn() }, 1000);
    tracker.observe(
      {
        type: "message.updated",
        driver,
        message: {
          id: MessageId.make("m-2"),
          threadId,
          runId,
          nodeId,
          createdBy: "agent",
          creationSource: "provider",
          role: "assistant",
          text: "Hi",
          attachments: [],
          streaming: true,
          createdAt: DateTime.makeUnsafe(1500),
          updatedAt: DateTime.makeUnsafe(1500),
        },
      },
      1500,
    );
    tracker.observe(
      {
        type: "message.updated",
        driver,
        message: {
          id: MessageId.make("m-2"),
          threadId,
          runId,
          nodeId,
          createdBy: "agent",
          creationSource: "provider",
          role: "assistant",
          text: "Hi there!",
          attachments: [],
          streaming: false,
          createdAt: DateTime.makeUnsafe(1500),
          updatedAt: DateTime.makeUnsafe(2500),
        },
      },
      2500,
    );
    tracker.observe(
      {
        type: "provider_thread.updated",
        driver,
        providerThread: {
          id: providerThreadId,
          appThreadId: threadId,
          ownerNodeId: nodeId,
          driver,
          providerInstanceId: ProviderInstanceId.make("codex"),
          providerSessionId: ProviderSessionId.make("ps-1"),
          nativeThreadRef: null,
          nativeConversationHeadRef: null,
          status: "active",
          firstRunOrdinal: 1,
          lastRunOrdinal: 1,
          handoffIds: [],
          forkedFrom: null,
          contextUsage: {
            usedTokens: 2500,
            inputTokens: 2000,
            outputTokens: 350,
          },
          createdAt: DateTime.makeUnsafe(0),
          updatedAt: DateTime.makeUnsafe(2500),
        },
      },
      2500,
    );

    const terminal = tracker.observe(
      {
        type: "provider_turn.updated",
        driver,
        providerTurn: makeTurn({
          status: "completed",
          completedAt: DateTime.makeUnsafe(2500),
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "unavailable",
            hasSubagents: false,
          },
        }),
      },
      2500,
    );

    expect(terminal.type).toBe("provider_turn.updated");
    if (terminal.type === "provider_turn.updated") {
      expect(terminal.providerTurn.throughput).toEqual({
        prefillTokens: 1200,
        prefillDurationMs: 500,
        decodeTokens: 150,
        decodeDurationMs: 1000,
        timingSource: "observed",
      });
    }
  });
});
