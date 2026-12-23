import * as Schema from "effect/Schema";

import { ThreadId, TurnItemId } from "./baseSchemas.ts";

/** The http(s) page a user action card may open, or null for anything else. */
export function userActionRequestPageUrl(value: string): URL | null {
  // React Native's URL has no `canParse`.
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && url.host !== "" ? url : null;
  } catch {
    return null;
  }
}

export const UserActionRequestAnswerInput = Schema.Struct({
  threadId: ThreadId,
  turnItemId: TurnItemId,
  answer: Schema.Union([
    Schema.Struct({ type: Schema.Literal("complete") }),
    Schema.Struct({ type: Schema.Literal("decline") }),
  ]),
});
export type UserActionRequestAnswerInput = typeof UserActionRequestAnswerInput.Type;

export const USER_ACTION_REQUEST_UNCOMPLETED_NOTE = {
  declined:
    "The user declined. Don't ask again in chat or another way; say what's blocked and continue without it.",
  cancelled:
    "The card closed with the run. Ask again with a new clientRequestId only if the action is still needed.",
  timed_out:
    "No answer in time. Ask again with a new clientRequestId only if the action is still needed.",
} as const;

const USER_ACTION_REQUEST_FAILURE_MESSAGES = {
  load_failed: "Could not load the action request.",
  not_found: "This action request no longer exists.",
  already_answered: "This action request was already answered.",
  agent_stopped: "The agent that asked has stopped, so this action is no longer waited on.",
  record_failed: "Could not update the action request.",
} as const;

export const UserActionRequestFailureReason = Schema.Literals(
  Object.keys(USER_ACTION_REQUEST_FAILURE_MESSAGES) as Array<
    keyof typeof USER_ACTION_REQUEST_FAILURE_MESSAGES
  >,
);
export type UserActionRequestFailureReason = typeof UserActionRequestFailureReason.Type;

export class UserActionRequestError extends Schema.TaggedError<UserActionRequestError>()(
  "UserActionRequestError",
  {
    reason: UserActionRequestFailureReason,
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message(): string {
    return USER_ACTION_REQUEST_FAILURE_MESSAGES[this.reason];
  }
}
