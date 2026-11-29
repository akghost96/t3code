import { TurnThroughput, type UsageProviderKind } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

export class TurnThroughputHistoryReadError extends Schema.TaggedError<TurnThroughputHistoryReadError>()(
  "TurnThroughputHistoryReadError",
  { sinceIso: Schema.String, untilIso: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not read persisted turn throughput history.";
  }
}

export interface TurnThroughputRecord {
  readonly provider: UsageProviderKind;
  readonly model: string;
  readonly timestampMs: number;
  readonly throughput: TurnThroughput;
}

const decodeThroughput = Schema.decodeUnknownOption(Schema.fromJsonString(TurnThroughput));

const DRIVER_TO_USAGE_PROVIDER: Readonly<Record<string, UsageProviderKind>> = {
  claudeAgent: "claude",
  codex: "codex",
  grok: "grok",
  cursor: "cursor",
  opencode: "opencode",
  antigravity: "antigravity",
  pi: "pi",
  muse: "muse",
};

export class TurnThroughputHistory extends Context.Service<
  TurnThroughputHistory,
  {
    readonly readWindow: (input: {
      readonly sinceIso: string;
      readonly untilIso: string;
    }) => Effect.Effect<readonly TurnThroughputRecord[], TurnThroughputHistoryReadError>;
  }
>()("t3/usage/TurnThroughputHistory") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const readWindow = Effect.fn("TurnThroughputHistory.readWindow")(function* (input: {
    readonly sinceIso: string;
    readonly untilIso: string;
  }) {
    const rows = yield* sql<{
      readonly driver: string | null;
      readonly completed_at: string;
      readonly turn_model: string | null;
      readonly usage_model: string | null;
      readonly run_model: string | null;
      readonly throughput_json: string | null;
    }>`
      SELECT
        COALESCE(thread.driver, thread.provider) AS driver,
        turn.completed_at AS completed_at,
        json_extract(turn.payload_json, '$.model') AS turn_model,
        json_extract(turn.payload_json, '$.turnTokenUsage.models[0]') AS usage_model,
        json_extract(run.payload_json, '$.modelSelection.model') AS run_model,
        json_extract(turn.payload_json, '$.throughput') AS throughput_json
      FROM orchestration_v2_projection_provider_turns AS turn
      INNER JOIN orchestration_v2_projection_provider_threads AS thread
        ON thread.provider_thread_id = turn.provider_thread_id
      LEFT JOIN orchestration_v2_projection_run_attempts AS attempt
        ON attempt.attempt_id = turn.run_attempt_id
        AND attempt.thread_id = turn.thread_id
      LEFT JOIN orchestration_v2_projection_runs AS run
        ON run.run_id = attempt.run_id
        AND run.thread_id = attempt.thread_id
      WHERE turn.completed_at IS NOT NULL
        AND json_extract(turn.payload_json, '$.throughput') IS NOT NULL
        AND turn.completed_at >= ${input.sinceIso}
        AND turn.completed_at <= ${input.untilIso}
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError(
        (cause) =>
          new TurnThroughputHistoryReadError({
            sinceIso: input.sinceIso,
            untilIso: input.untilIso,
            cause,
          }),
      ),
    );

    const records: TurnThroughputRecord[] = [];
    for (const row of rows) {
      if (row.driver === null || row.throughput_json === null) continue;
      const provider = DRIVER_TO_USAGE_PROVIDER[row.driver];
      if (provider === undefined) continue;
      const model = (row.turn_model ?? row.usage_model ?? row.run_model)?.trim();
      if (!model) continue;
      const timestampMs = Date.parse(row.completed_at);
      if (!Number.isFinite(timestampMs)) continue;
      const throughput = decodeThroughput(row.throughput_json);
      if (Option.isNone(throughput)) continue;
      records.push({
        provider,
        model,
        timestampMs,
        throughput: throughput.value,
      });
    }
    return records;
  });
  return TurnThroughputHistory.of({ readWindow });
});

export const layer = Layer.effect(TurnThroughputHistory, make);
