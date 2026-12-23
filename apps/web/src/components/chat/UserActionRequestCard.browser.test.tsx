import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, NodeId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { UserActionRequestItem } from "@t3tools/client-runtime/user-action-request";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { serverEnvironment } from "../../state/server";
import { UserActionRequestCard } from "./UserActionRequestCard";

const ENV_ID = EnvironmentId.make("environment-local");
const now = DateTime.makeUnsafe("2026-06-01T12:00:00.000Z");

const makeItem = (overrides: Partial<UserActionRequestItem> = {}): UserActionRequestItem => ({
  id: TurnItemId.make("turn-item:user-action:1"),
  threadId: ThreadId.make("thread-1"),
  runId: RunId.make("run-1"),
  nodeId: NodeId.make("node-1"),
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "waiting",
  title: "Approve sign-in",
  startedAt: now,
  completedAt: null,
  updatedAt: now,
  type: "user_action_request",
  label: "Approve sign-in",
  reason: "Confirm the OAuth approval prompt in the browser live view.",
  url: "https://accounts.example.com/verify",
  actionLabel: "Open live view",
  actionStatus: "pending",
  ...overrides,
});

function createHarness(allowAnswer = true) {
  const permissionAtom = serverEnvironment.answerUserActionRequest.permissionAtom(ENV_ID);
  const registry = AtomRegistry.make({
    initialValues: [Atom.initialValue(permissionAtom, allowAnswer)],
  });
  registry.mount(permissionAtom);
  const answer = vi.fn<(request: unknown) => void>();
  const spy = vi
    .spyOn(serverEnvironment.answerUserActionRequest, "run")
    .mockImplementation((_registry, request) =>
      Effect.sync(() => {
        answer(request);
        return undefined;
      }),
    );
  return {
    registry,
    answer,
    [Symbol.dispose]: () => {
      spy.mockRestore();
      registry.dispose();
    },
  };
}

it("renders the pending card with link and submits Done and Decline", async () => {
  using harness = createHarness(true);
  const item = makeItem();
  await using screen = await render(
    <RegistryContext.Provider value={harness.registry}>
      <UserActionRequestCard environmentId={ENV_ID} item={item} visibility="local" />
    </RegistryContext.Provider>,
  );

  await expect.element(screen.getByText("Approve sign-in")).toBeVisible();
  const link = screen.getByRole("link", { name: "Open live view" });
  await expect.element(link).toHaveAttribute("href", "https://accounts.example.com/verify");
  await expect.element(link).toHaveAttribute("target", "_blank");

  await screen.getByRole("button", { name: "Done" }).click();
  expect(harness.answer).toHaveBeenCalledWith({
    environmentId: ENV_ID,
    input: {
      threadId: item.threadId,
      turnItemId: item.id,
      answer: { type: "complete" },
    },
  });

  await screen.getByRole("button", { name: "Decline" }).click();
  expect(harness.answer).toHaveBeenLastCalledWith({
    environmentId: ENV_ID,
    input: {
      threadId: item.threadId,
      turnItemId: item.id,
      answer: { type: "decline" },
    },
  });
});

it("disables confirmation buttons when the session cannot operate threads", async () => {
  using harness = createHarness(false);
  await using screen = await render(
    <RegistryContext.Provider value={harness.registry}>
      <UserActionRequestCard environmentId={ENV_ID} item={makeItem()} visibility="local" />
    </RegistryContext.Provider>,
  );

  await expect.element(screen.getByRole("button", { name: "Done" })).toBeDisabled();
  await expect.element(screen.getByRole("button", { name: "Decline" })).toBeDisabled();
  await expect
    .element(
      screen.getByText("Only someone who can run agents on this machine can confirm or decline."),
    )
    .toBeVisible();
});

it("renders compact rows once answered or when inherited from another thread", async () => {
  using harness = createHarness(true);
  await using screen = await render(
    <RegistryContext.Provider value={harness.registry}>
      <div>
        <UserActionRequestCard
          environmentId={ENV_ID}
          item={makeItem({ actionStatus: "completed", status: "completed" })}
          visibility="local"
        />
        <UserActionRequestCard
          environmentId={ENV_ID}
          item={makeItem({ actionStatus: "pending" })}
          visibility="inherited"
        />
      </div>
    </RegistryContext.Provider>,
  );

  await expect.element(screen.getByText("Approve sign-in · Completed")).toBeVisible();
  await expect
    .element(screen.getByText("Approve sign-in · Waiting for an answer in the original thread"))
    .toBeVisible();
});
