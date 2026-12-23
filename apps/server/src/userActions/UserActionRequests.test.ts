import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { CodexProviderCapabilities } from "../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as LegacyV1ThreadImporter from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as UserActionRequests from "./UserActionRequests.ts";

const now = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
const threadId = ThreadId.make("thread-user-action");
const turnItemId = TurnItemId.make("turn-item:user-action-request:1");
const projectId = ProjectId.make("project-1");
const instanceId = ProviderInstanceId.make("codex");
const driver = ProviderDriverKind.make("codex");
const modelSelection = { instanceId, model: "gpt-5.4" };
const providerSessionId = ProviderSessionId.make("session-1");
const providerThreadId = ProviderThreadId.make("provider-thread-1");
const runId = RunId.make("run-1");
const rootNodeId = NodeId.make("node-1");
const attemptId = RunAttemptId.make("attempt-1");
const providerTurnId = ProviderTurnId.make("provider-turn-1");

const stubAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
  instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("UserActionRequests.test does not open provider sessions"),
};

const withService = <A, E>(
  body: (input: {
    readonly service: UserActionRequests.UserActionRequests["Service"];
    readonly dispatched: Array<OrchestrationV2ServerCommand>;
  }) => Effect.Effect<A, E>,
  options: {
    readonly initialStatus?: "pending" | "completed" | "declined" | "cancelled";
    readonly runStatus?: "running" | "completed";
    readonly missing?: boolean;
    readonly closedFirst?: boolean;
  } = {},
) =>
  Effect.gen(function* () {
    const dispatched: Array<OrchestrationV2ServerCommand> = [];
    const layerDb = SqlitePersistence.layerMemory;
    const layerSettings = ServerSettings.layerTest();
    const layerProjection = ProjectionStore.layer.pipe(
      Layer.provide(NodeCrypto.layerDigest),
      Layer.provide(layerDb),
    );
    const layerCore = ProviderReplayHarness.layerWithRegistry(
      { name: "user-action-requests" },
      ProviderAdapterRegistry.layerFromAdapters([stubAdapter]),
      { databaseLayer: layerDb, runEffectWorker: false },
    );
    const layerRealThreads = ThreadManagementService.layer.pipe(
      Layer.provideMerge(layerCore),
      Layer.provide(
        LegacyV1ThreadImporter.layer.pipe(Layer.provide(layerCore), Layer.provide(layerDb)),
      ),
      Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(layerDb))),
      Layer.provideMerge(layerSettings),
    );
    const layerThreads = Layer.effect(
      ThreadManagementService.ThreadManagementService,
      Effect.map(ThreadManagementService.ThreadManagementService, (real) =>
        ThreadManagementService.ThreadManagementService.of({
          ...real,
          dispatch: (command) =>
            Effect.gen(function* () {
              dispatched.push(command);
              if (options.closedFirst && command.type === "user_action_request.record") {
                yield* real.dispatch({
                  ...command,
                  commandId: CommandId.make(`${command.commandId}:raced-cancel`),
                  actionStatus: "cancelled",
                });
              }
              return yield* real.dispatch(command);
            }),
        }),
      ),
    ).pipe(Layer.provide(layerRealThreads));

    const layerAll = UserActionRequests.layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          NodeCrypto.layer,
          NodeServices.layer,
          layerCore,
          layerProjection,
          layerThreads,
        ),
      ),
    );

    return yield* Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const runStatus = options.runStatus ?? "running";
      const actionStatus = options.initialStatus ?? "pending";
      yield* projections.apply({
        id: EventId.make("seed:thread"),
        type: "thread.created",
        threadId,
        occurredAt: now,
        payload: {
          id: threadId,
          projectId,
          title: "User action request thread",
          providerInstanceId: instanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
          activeProviderThreadId: providerThreadId,
          lineage: {
            rootThreadId: threadId,
            parentThreadId: null,
            relationshipToParent: null,
          },
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        },
      });
      yield* projections.apply({
        id: EventId.make("seed:provider-session"),
        type: "provider-session.attached",
        threadId,
        occurredAt: now,
        payload: {
          id: providerSessionId,
          driver,
          providerInstanceId: instanceId,
          status: "ready",
          cwd: "/repo",
          model: modelSelection.model,
          capabilities: CodexProviderCapabilities,
          createdAt: now,
          updatedAt: now,
          lastError: null,
        },
      });
      yield* projections.apply({
        id: EventId.make("seed:provider-thread"),
        type: "provider-thread.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: providerThreadId,
          driver,
          providerInstanceId: instanceId,
          providerSessionId,
          appThreadId: threadId,
          ownerNodeId: null,
          nativeThreadRef: { driver, nativeId: "native-1", strength: "strong" },
          nativeConversationHeadRef: null,
          status: "idle",
          firstRunOrdinal: 1,
          lastRunOrdinal: 1,
          handoffIds: [],
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
        },
      });
      yield* projections.apply({
        id: EventId.make("seed:run"),
        type: "run.created",
        threadId,
        occurredAt: now,
        payload: {
          id: runId,
          threadId,
          ordinal: 1,
          providerInstanceId: instanceId,
          modelSelection,
          providerThreadId,
          userMessageId: MessageId.make("message-1"),
          rootNodeId,
          activeAttemptId: attemptId,
          status: runStatus,
          requestedAt: now,
          startedAt: now,
          completedAt: runStatus === "completed" ? now : null,
          checkpointId: null,
          contextHandoffId: null,
        },
      });
      yield* projections.apply({
        id: EventId.make("seed:node"),
        type: "node.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: rootNodeId,
          threadId,
          runId,
          parentNodeId: null,
          rootNodeId,
          kind: "root_turn",
          status: runStatus,
          countsForRun: true,
          providerThreadId,
          providerTurnId,
          nativeItemRef: null,
          runtimeRequestId: null,
          checkpointScopeId: null,
          startedAt: now,
          completedAt: runStatus === "completed" ? now : null,
        },
      });
      yield* projections.apply({
        id: EventId.make("seed:attempt"),
        type: "run-attempt.created",
        threadId,
        occurredAt: now,
        payload: {
          id: attemptId,
          runId,
          attemptOrdinal: 1,
          rootNodeId,
          providerInstanceId: instanceId,
          providerThreadId,
          providerTurnId,
          reason: "initial",
          status: runStatus,
          startedAt: now,
          completedAt: runStatus === "completed" ? now : null,
        },
      });
      yield* projections.apply({
        id: EventId.make("seed:turn"),
        type: "provider-turn.updated",
        threadId,
        occurredAt: now,
        payload: {
          id: providerTurnId,
          providerThreadId,
          nodeId: rootNodeId,
          runAttemptId: attemptId,
          nativeTurnRef: { driver, nativeId: "turn-1", strength: "strong" },
          ordinal: 1,
          status: runStatus,
          startedAt: now,
          completedAt: runStatus === "completed" ? now : null,
        },
      });
      if (!options.missing) {
        yield* projections.apply({
          id: EventId.make("seed:user-action-request"),
          type: "turn-item.updated",
          threadId,
          runId,
          nodeId: rootNodeId,
          occurredAt: now,
          payload: {
            id: turnItemId,
            threadId,
            runId,
            nodeId: rootNodeId,
            providerThreadId,
            providerTurnId,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: actionStatus === "pending" ? "waiting" : "completed",
            title: "Approve browser sign-in",
            startedAt: now,
            completedAt: actionStatus === "pending" ? null : now,
            updatedAt: now,
            type: "user_action_request",
            label: "Approve browser sign-in",
            reason: "Approve the OAuth prompt in the live view.",
            url: "https://accounts.example.com/verify",
            actionLabel: "Open live view",
            actionStatus,
          },
        });
      }

      const service = yield* UserActionRequests.UserActionRequests;
      return yield* body({ service, dispatched });
    }).pipe(Effect.provide(layerAll));
  }).pipe(Effect.provide(NodeServices.layer));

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
          runId,
          nodeId: rootNodeId,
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
