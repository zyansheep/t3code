import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { UserActionRequestAnswerInput } from "@t3tools/contracts/userActionRequest";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import { errorDisplayMessage } from "./errors/translatable.ts";
import { secretRequestLink } from "./secretRequest.ts";

export type UserActionRequestItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "user_action_request" }
>;

export const userActionRequestLink = (item: Pick<UserActionRequestItem, "url" | "reason">) =>
  secretRequestLink(item);

export type UserActionRequestDisplay =
  | { readonly kind: "pending" }
  | { readonly kind: "pending-elsewhere"; readonly label: string }
  | {
      readonly kind: "answered";
      readonly outcome: "completed" | "declined" | "ended";
      readonly label: string;
    };

const PENDING_DISPLAY: UserActionRequestDisplay = { kind: "pending" };

export function userActionRequestDisplay(
  item: Pick<UserActionRequestItem, "actionStatus">,
  visibility: "local" | "inherited" | "synthetic",
  resolve: M = mSource,
): UserActionRequestDisplay {
  switch (item.actionStatus) {
    case "pending":
      return visibility === "local"
        ? PENDING_DISPLAY
        : {
            kind: "pending-elsewhere",
            label: resolve(msg("Waiting for an answer in the original thread")),
          };
    case "completed":
      return {
        kind: "answered",
        outcome: "completed",
        label: resolve(msg("Completed")),
      };
    case "declined":
      return { kind: "answered", outcome: "declined", label: resolve(msg("Declined")) };
    case "cancelled":
      return { kind: "answered", outcome: "ended", label: resolve(msg("Request ended")) };
  }
}

export function userActionRequestAnswerInput(
  item: Pick<UserActionRequestItem, "id" | "threadId">,
  type: "complete" | "decline",
): UserActionRequestAnswerInput {
  return {
    threadId: item.threadId,
    turnItemId: item.id,
    answer: { type },
  };
}

const USER_FACING_FAILURE_TAGS = new Set([
  "UserActionRequestError",
  "EnvironmentAuthorizationError",
]);

export function userActionRequestFailureMessage(failure: unknown, resolve: M = mSource): string {
  if (
    typeof failure === "object" &&
    failure !== null &&
    "_tag" in failure &&
    typeof failure._tag === "string" &&
    USER_FACING_FAILURE_TAGS.has(failure._tag) &&
    "message" in failure &&
    typeof failure.message === "string" &&
    failure.message.trim().length > 0
  ) {
    return errorDisplayMessage(failure, resolve) ?? failure.message;
  }
  return resolve(msg("Could not answer the request. Try again."));
}
