import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  userActionRequestAnswerInput,
  userActionRequestDisplay,
  userActionRequestFailureMessage,
  userActionRequestLink,
  type UserActionRequestItem,
} from "@t3tools/client-runtime/user-action-request";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import * as Function from "effect/Function";
import { T, useMessages, Var } from "gt-react";
import { CheckIcon, ExternalLinkIcon, MinusIcon } from "lucide-react";
import { useRef, useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { WorkLogRow } from "./WorkLog";

export function UserActionRequestCard(props: {
  readonly environmentId: EnvironmentId;
  readonly item: UserActionRequestItem;
  readonly visibility: OrchestrationV2ProjectedTurnItem["visibility"];
}) {
  const { item } = props;
  const messages = useMessages();
  const display = userActionRequestDisplay(item, props.visibility, messages);
  if (display.kind === "answered" || display.kind === "pending-elsewhere") {
    const Icon =
      display.kind === "pending-elsewhere"
        ? ExternalLinkIcon
        : display.outcome === "completed"
          ? CheckIcon
          : MinusIcon;
    return (
      <WorkLogRow
        data-v2-item-type={item.type}
        icon={<Icon className="size-3.5 text-icon-muted" aria-hidden />}
        label={
          <>
            {item.label} · {display.label}
          </>
        }
      />
    );
  }
  return <PendingUserActionRequestCard environmentId={props.environmentId} item={item} />;
}

function PendingUserActionRequestCard(props: {
  readonly environmentId: EnvironmentId;
  readonly item: UserActionRequestItem;
}) {
  const { item } = props;
  const messages = useMessages();
  const answer = useAtomCommand(serverEnvironment.answerUserActionRequest, {
    label: "answer user action request",
    reportFailure: false,
    reportDefect: false,
  });
  const canAnswer = useAtomValue(
    serverEnvironment.answerUserActionRequest.permissionAtom(props.environmentId),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Two clicks can land before a render.
  const inFlight = useRef(false);
  const disabled = submitting || !canAnswer;

  const send = async (type: "complete" | "decline") => {
    if (inFlight.current || !canAnswer) return;
    inFlight.current = true;
    setSubmitting(true);
    setError(null);
    const result = await answer({
      environmentId: props.environmentId,
      input: userActionRequestAnswerInput(item, type),
    }).finally(() => {
      inFlight.current = false;
      setSubmitting(false);
    });
    if (result._tag === "Success") return;
    if (!isAtomCommandInterrupted(result)) {
      Function.pipe(
        squashAtomCommandFailure(result),
        (failure) => userActionRequestFailureMessage(failure, messages),
        setError,
      );
    }
  };

  const link = userActionRequestLink(item);

  return (
    <section
      data-v2-item-type={item.type}
      aria-label={item.label}
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-border/60 bg-card p-4"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-sm font-medium text-foreground">{item.label}</p>
        {item.reason.trim() ? (
          <p className="text-sm wrap-anywhere text-muted-foreground">{item.reason}</p>
        ) : null}
      </div>
      {link !== null ? (
        <div className="flex min-w-0 flex-col items-start gap-1.5">
          <Button
            variant="outline"
            size="sm"
            render={<a href={link.href} target="_blank" rel="noopener noreferrer" />}
          >
            {item.actionLabel ?? (
              <T>
                Open <Var>{link.host}</Var>
              </T>
            )}
            <ExternalLinkIcon aria-hidden />
          </Button>
          {item.url !== undefined ? (
            <p className="font-mono text-xs break-all text-muted-foreground">{item.url}</p>
          ) : null}
        </div>
      ) : null}
      {error !== null ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : !canAnswer ? (
        <p className="text-xs text-muted-foreground">
          <T>Only someone who can run agents on this machine can confirm or decline.</T>
        </p>
      ) : null}
      <div className="flex items-center justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost-muted"
          disabled={disabled}
          onClick={() => void send("decline")}
        >
          <T>Decline</T>
        </Button>
        <Button type="button" size="sm" disabled={disabled} onClick={() => void send("complete")}>
          <T>Done</T>
        </Button>
      </div>
    </section>
  );
}
