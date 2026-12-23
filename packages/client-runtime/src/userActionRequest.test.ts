import { ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { UserActionRequestError } from "@t3tools/contracts/userActionRequest";
import { describe, expect, it } from "vite-plus/test";

import {
  userActionRequestAnswerInput,
  userActionRequestDisplay,
  userActionRequestFailureMessage,
  userActionRequestLink,
} from "./userActionRequest.ts";

describe("userActionRequestDisplay", () => {
  it("hides the interactive card for requests inherited from another thread", () => {
    expect(userActionRequestDisplay({ actionStatus: "pending" }, "inherited")).toEqual({
      kind: "pending-elsewhere",
      label: "Waiting for an answer in the original thread",
    });
    expect(userActionRequestDisplay({ actionStatus: "pending" }, "local")).toEqual({
      kind: "pending",
    });
    expect(userActionRequestDisplay({ actionStatus: "completed" }, "local")).toEqual({
      kind: "answered",
      outcome: "completed",
      label: "Completed",
    });
    expect(userActionRequestDisplay({ actionStatus: "declined" }, "local")).toEqual({
      kind: "answered",
      outcome: "declined",
      label: "Declined",
    });
    expect(userActionRequestDisplay({ actionStatus: "cancelled" }, "local")).toEqual({
      kind: "answered",
      outcome: "ended",
      label: "Request ended",
    });
  });
});

describe("userActionRequestLink", () => {
  it("accepts http(s) URLs from url or a single link in reason and rejects other schemes", () => {
    expect(
      userActionRequestLink({
        url: "https://accounts.example.com/verify",
        reason: "Approve the sign-in.",
      }),
    ).toEqual({ href: "https://accounts.example.com/verify", host: "accounts.example.com" });
    expect(
      userActionRequestLink({
        reason: "Open https://accounts.example.com/live to continue.",
      }),
    ).toEqual({ href: "https://accounts.example.com/live", host: "accounts.example.com" });
    expect(
      userActionRequestLink({
        url: "javascript:alert(1)",
        reason: "Click to run.",
      }),
    ).toBeNull();
  });
});

describe("userActionRequestAnswerInput", () => {
  it("builds complete and decline payloads", () => {
    const item = {
      id: TurnItemId.make("turn-item:user-action:1"),
      threadId: ThreadId.make("thread-1"),
    };
    expect(userActionRequestAnswerInput(item, "complete")).toEqual({
      threadId: item.threadId,
      turnItemId: item.id,
      answer: { type: "complete" },
    });
    expect(userActionRequestAnswerInput(item, "decline")).toEqual({
      threadId: item.threadId,
      turnItemId: item.id,
      answer: { type: "decline" },
    });
  });
});

describe("userActionRequestFailureMessage", () => {
  it("passes known server errors through and hides unexpected errors", () => {
    const err = new UserActionRequestError({ reason: "already_answered" });
    expect(userActionRequestFailureMessage(err)).toBe(err.message);
    expect(userActionRequestFailureMessage(new Error("internal stack"))).toBe(
      "Could not answer the request. Try again.",
    );
  });
});
