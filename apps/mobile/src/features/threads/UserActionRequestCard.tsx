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
import { T, useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { View, type ColorValue } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

const LINK_SYMBOL: AppSymbolName = { ios: "arrow.up.right.square", android: "public" };

export function UserActionRequestCard(props: {
  readonly environmentId: EnvironmentId;
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
  readonly iconColor: ColorValue;
}) {
  const m = useMessages();
  const { item, visibility } = props.projectedItem;
  if (item.type !== "user_action_request") return null;
  const display = userActionRequestDisplay(item, visibility, m);
  if (display.kind === "pending") {
    return <PendingUserActionRequest environmentId={props.environmentId} item={item} />;
  }
  const icon: AppSymbolName =
    display.kind === "pending-elsewhere"
      ? LINK_SYMBOL
      : display.outcome === "completed"
        ? "checkmark"
        : "minus";
  return (
    <View className="mb-3 min-h-9 flex-row items-center gap-2 px-1">
      <SymbolView name={icon} size={13} tintColor={props.iconColor} type="monochrome" />
      <Text className="flex-1 font-sans text-sm text-foreground-muted" numberOfLines={2}>
        {item.label} · {display.label}
      </Text>
    </View>
  );
}

function PendingUserActionRequest(props: {
  readonly environmentId: EnvironmentId;
  readonly item: UserActionRequestItem;
}) {
  const m = useMessages();
  const gt = useGT();
  const { item } = props;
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
  // Two taps can land before a re-render; this guard is synchronous.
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
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    Function.pipe(
      squashAtomCommandFailure(result),
      (failure) => userActionRequestFailureMessage(failure, m),
      setError,
    );
  };

  const link = userActionRequestLink(item);

  return (
    <View className="mb-3 gap-3 rounded-2xl border border-border bg-surface-elevated p-4">
      <View className="gap-1">
        <Text className="font-sans text-base font-semibold text-foreground" selectable>
          {item.label}
        </Text>
        {item.reason.trim() ? (
          <Text className="font-sans text-sm leading-5 text-foreground-muted" selectable>
            {item.reason}
          </Text>
        ) : null}
      </View>
      {link !== null ? (
        <View className="gap-1.5">
          <Button
            label={item.actionLabel ?? gt`Open ${{ host: link.host }}`}
            tone="secondary"
            fullWidth
            onPress={() => void tryOpenExternalUrl(link.href, "user-action-request")}
          />
          {item.url !== undefined ? (
            <Text selectable className="font-mono text-xs text-foreground-muted">
              {item.url}
            </Text>
          ) : null}
        </View>
      ) : null}
      {error !== null ? (
        <Text className="font-sans text-xs text-danger" selectable>
          {error}
        </Text>
      ) : !canAnswer ? (
        <Text className="font-sans text-xs text-foreground-muted">
          <T>Only someone who can run agents on this machine can confirm or decline.</T>
        </Text>
      ) : null}
      <View className="gap-2">
        <Button
          label={gt`Done`}
          tone="primary"
          fullWidth
          disabled={disabled}
          onPress={() => void send("complete")}
        />
        <Button
          label={gt`Decline`}
          tone="text"
          fullWidth
          disabled={disabled}
          onPress={() => void send("decline")}
        />
      </View>
    </View>
  );
}
