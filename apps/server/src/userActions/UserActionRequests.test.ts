import { assert, it } from "@effect/vitest";
import {
  CommandId,
  NodeId,
  type OrchestrationV2ServerCommand,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as UserActionRequests from "./UserActionRequests.ts";

const threadId = ThreadId.make("thread-user-action");
const turnItemId = TurnItemId.make("turn-item:user-action-request:1");
const projectId = ProjectId.make("project-1");

const withService = <A, E>(
  body: (input: {
    readonly service: UserActionRequests.UserActionRequests["Service"];
    readonly dispatched: Array<OrchestrationV2ServerCommand>;
  }) => Effect.Effect<A, E>,
  options: {
    readonly initialStatus?: "pending" | "completed" | "declined" | "cancelled";
    readonly runStatus?: string;
    readonly missing?: boolean;
    readonly closedFirst?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    const dispatched: Array<OrchestrationV2ServerCommand> = [];
    let actionStatus = options.initialStatus ?? "pending";
    const layer = UserActionRequests.layer.pipe(
      Layer.provide(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: () =>
            Effect.succeed({
              thread: { id: threadId, projectId },
              runs: [{ id: "run-1", status: options.runStatus ?? "running" }],
              turnItems: options.missing
                ? []
                : [
                    {
                      id: turnItemId,
                      threadId,
                      runId: "run-1",
                      nodeId: "node-1",
                      type: "user_action_request",
                      label: "Approve browser sign-in",
                      reason: "Approve the OAuth prompt in the live view.",
                      url: "https://accounts.example.com/verify",
                      actionLabel: "Open live view",
                      actionStatus,
                    },
                  ],
            } as never),
          dispatch: (command) =>
            Effect.sync(() => {
              dispatched.push(command);
              if (command.type === "user_action_request.record") {
                actionStatus = options.closedFirst ? "cancelled" : command.actionStatus;
              }
            }) as never,
        } satisfies Partial<ThreadManagementService.ThreadManagementService["Service"]>),
      ),
    );
    return yield* Effect.gen(function* () {
      const service = yield* UserActionRequests.UserActionRequests;
      return yield* body({ service, dispatched });
    }).pipe(Effect.provide(layer));
  });

it.effect("completes and declines pending user action requests", () =>
  Effect.gen(function* () {
    yield* withService(({ service, dispatched }) =>
      Effect.gen(function* () {
        yield* service.answer({
          threadId,
          turnItemId,
          answer: { type: "complete" },
        });
        assert.equal(dispatched.length, 1);
        assert.deepStrictEqual(dispatched[0], {
          type: "user_action_request.record",
          commandId: CommandId.make(`user-action-request:${turnItemId}:completed`),
          threadId,
          runId: RunId.make("run-1"),
          nodeId: NodeId.make("node-1"),
          turnItemId,
          label: "Approve browser sign-in",
          reason: "Approve the OAuth prompt in the live view.",
          url: "https://accounts.example.com/verify",
          actionLabel: "Open live view",
          actionStatus: "completed",
        });
      }),
    );

    yield* withService(({ service, dispatched }) =>
      Effect.gen(function* () {
        yield* service.answer({
          threadId,
          turnItemId,
          answer: { type: "decline" },
        });
        assert.equal(dispatched.length, 1);
        const cmd = dispatched[0];
        assert.equal(cmd?.type, "user_action_request.record");
        if (cmd?.type === "user_action_request.record") {
          assert.equal(cmd.actionStatus, "declined");
        }
      }),
    );
  }),
);

it.effect("rejects missing, already answered, stopped, and raced requests", () =>
  Effect.gen(function* () {
    const missing = yield* withService(
      ({ service }) =>
        service.answer({ threadId, turnItemId, answer: { type: "complete" } }).pipe(Effect.flip),
      { missing: true },
    );
    assert.equal(missing.reason, "not_found");

    const already = yield* withService(
      ({ service }) =>
        service.answer({ threadId, turnItemId, answer: { type: "complete" } }).pipe(Effect.flip),
      { initialStatus: "completed" },
    );
    assert.equal(already.reason, "already_answered");

    const stopped = yield* withService(
      ({ service }) =>
        service.answer({ threadId, turnItemId, answer: { type: "complete" } }).pipe(Effect.flip),
      { runStatus: "completed" },
    );
    assert.equal(stopped.reason, "agent_stopped");

    const raced = yield* withService(
      ({ service }) =>
        service.answer({ threadId, turnItemId, answer: { type: "complete" } }).pipe(Effect.flip),
      { closedFirst: true },
    );
    assert.equal(raced.reason, "agent_stopped");
  }),
);
