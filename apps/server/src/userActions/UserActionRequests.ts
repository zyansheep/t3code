import { CommandId } from "@t3tools/contracts/baseSchemas";
import {
  UserActionRequestError,
  type UserActionRequestAnswerInput,
} from "@t3tools/contracts/userActionRequest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";

export class UserActionRequests extends Context.Service<
  UserActionRequests,
  {
    readonly answer: (
      input: UserActionRequestAnswerInput,
    ) => Effect.Effect<void, UserActionRequestError>;
  }
>()("t3/userActions/UserActionRequests") {}

const make = Effect.gen(function* () {
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const answerLock = yield* Semaphore.make(1);

  const answer: UserActionRequests["Service"]["answer"] = Effect.fn("UserActionRequests.answer")(
    function* (input) {
      yield* Effect.annotateCurrentSpan({
        "orchestration_v2.thread_id": input.threadId,
        "user_action_request.answer": input.answer.type,
      });
      const records = yield* threadManagement
        .getThreadRecords(input.threadId, ["runs", "turnItems"], {
          turnItemTypes: ["user_action_request"],
          messageRoles: [],
        })
        .pipe(
          Effect.mapError((cause) => new UserActionRequestError({ reason: "load_failed", cause })),
        );
      const item = records.turnItems.find((candidate) => candidate.id === input.turnItemId);
      if (item?.type !== "user_action_request" || item.runId === null || item.nodeId === null) {
        return yield* new UserActionRequestError({ reason: "not_found" });
      }
      if (item.actionStatus !== "pending") {
        return yield* new UserActionRequestError({ reason: "already_answered" });
      }
      const run = records.runs.find((candidate) => candidate.id === item.runId);
      if (run === undefined || ThreadManagementService.isTerminalRunStatus(run.status)) {
        return yield* new UserActionRequestError({ reason: "agent_stopped" });
      }
      const actionStatus = input.answer.type === "complete" ? "completed" : "declined";
      yield* threadManagement
        .dispatch({
          type: "user_action_request.record",
          commandId: CommandId.make(`user-action-request:${item.id}:${actionStatus}`),
          threadId: input.threadId,
          runId: item.runId,
          nodeId: item.nodeId,
          turnItemId: item.id,
          label: item.label,
          reason: item.reason,
          ...(item.url === undefined ? {} : { url: item.url }),
          ...(item.actionLabel === undefined ? {} : { actionLabel: item.actionLabel }),
          actionStatus,
        })
        .pipe(
          Effect.mapError(
            (cause) => new UserActionRequestError({ reason: "record_failed", cause }),
          ),
        );
      const recorded = yield* threadManagement
        .getThreadRecords(input.threadId, ["turnItems"], {
          turnItemTypes: ["user_action_request"],
          messageRoles: [],
        })
        .pipe(
          Effect.mapError(
            (cause) => new UserActionRequestError({ reason: "record_failed", cause }),
          ),
        );
      const card = recorded.turnItems.find((candidate) => candidate.id === item.id);
      if (card?.type === "user_action_request" && card.actionStatus !== actionStatus) {
        return yield* new UserActionRequestError({ reason: "agent_stopped" });
      }
    },
    answerLock.withPermits(1),
  );

  return { answer };
});

export const layer = Layer.effect(UserActionRequests, make);
