import { EnvironmentId, NodeId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts";
import type { UserActionRequestItem } from "@t3tools/client-runtime/user-action-request";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { UserActionRequestCard } from "./UserActionRequestCard";

const { answer, canAnswer } = vi.hoisted(() => ({
  answer:
    vi.fn<(request: unknown) => Promise<{ readonly _tag: "Success"; readonly value: undefined }>>(),
  canAnswer: { value: true },
}));

vi.mock(import("@effect/atom-react"), async (original) => ({
  ...(await original()),
  useAtomValue: (() => canAnswer.value) as never,
}));
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: (() => answer) as never,
}));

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

function resetMocks(allowAnswer = true) {
  answer.mockReset();
  answer.mockResolvedValue({ _tag: "Success", value: undefined });
  canAnswer.value = allowAnswer;
}

it("renders the pending card with link and submits Done and Decline", async () => {
  resetMocks(true);
  const item = makeItem();
  await using screen = await render(
    <UserActionRequestCard
      environmentId={EnvironmentId.make("environment-local")}
      item={item}
      visibility="local"
    />,
  );

  await expect.element(screen.getByText("Approve sign-in")).toBeVisible();
  const link = screen.getByRole("link", { name: "Open live view" });
  await expect.element(link).toHaveAttribute("href", "https://accounts.example.com/verify");
  await expect.element(link).toHaveAttribute("target", "_blank");

  await screen.getByRole("button", { name: "Done" }).click();
  expect(answer).toHaveBeenCalledWith({
    environmentId: EnvironmentId.make("environment-local"),
    input: {
      threadId: item.threadId,
      turnItemId: item.id,
      answer: { type: "complete" },
    },
  });

  await screen.getByRole("button", { name: "Decline" }).click();
  expect(answer).toHaveBeenLastCalledWith({
    environmentId: EnvironmentId.make("environment-local"),
    input: {
      threadId: item.threadId,
      turnItemId: item.id,
      answer: { type: "decline" },
    },
  });
});

it("disables confirmation buttons when the session cannot operate threads", async () => {
  resetMocks(false);
  await using screen = await render(
    <UserActionRequestCard
      environmentId={EnvironmentId.make("environment-local")}
      item={makeItem()}
      visibility="local"
    />,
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
  resetMocks(true);
  await using screen = await render(
    <div>
      <UserActionRequestCard
        environmentId={EnvironmentId.make("environment-local")}
        item={makeItem({ actionStatus: "completed", status: "completed" })}
        visibility="local"
      />
      <UserActionRequestCard
        environmentId={EnvironmentId.make("environment-local")}
        item={makeItem({ actionStatus: "pending" })}
        visibility="inherited"
      />
    </div>,
  );

  await expect.element(screen.getByText("Approve sign-in · Completed")).toBeVisible();
  await expect
    .element(screen.getByText("Approve sign-in · Waiting for an answer in the original thread"))
    .toBeVisible();
});
