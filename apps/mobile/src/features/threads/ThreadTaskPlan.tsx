import { deriveComposerTaskPlan } from "@t3tools/client-runtime/state/turn-item-presentation";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2PlanStep } from "@t3tools/contracts/orchestrationV2";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Platform, Pressable, ScrollView, View } from "react-native";
import Animated from "react-native-reanimated";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { MOTION_ENTER } from "../../lib/motion";
import { useThreadVisibleTurnItems } from "../../state/use-thread-detail";

type StepStatus = OrchestrationV2PlanStep["status"];

const STEP_LIST_MAX_HEIGHT = 200;

function StepIcon({ status }: { readonly status: StepStatus }) {
  return (
    <SymbolView
      name={
        status === "completed"
          ? "checkmark.circle.fill"
          : status === "running"
            ? "circle.inset.filled"
            : "circle.dashed"
      }
      size={16}
      tintColorClassName={status === "pending" ? "accent-icon-subtle" : "accent-primary"}
      type="monochrome"
    />
  );
}

/** The thread's task plan above the composer: the current step, expandable to all of them. */
export function ThreadTaskPlan({ threadRef }: { readonly threadRef: ScopedThreadRef | null }) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const steps = deriveComposerTaskPlan(
    useThreadVisibleTurnItems({
      environmentId: threadRef?.environmentId ?? null,
      threadId: threadRef?.threadId ?? null,
    }),
  );
  if (steps === null || steps.length === 0) return null;
  const total = steps.length;
  const done = steps.filter((step) => step.status === "completed").length;
  const current =
    steps.find((step) => step.status === "running") ??
    steps.find((step) => step.status === "pending");
  const title = current?.text ?? gt`Plan complete`;
  const stateLabel = (status: StepStatus) =>
    status === "running" ? gt`in progress` : status === "completed" ? gt`done` : gt`pending`;

  return (
    <View className={cn("shrink-0", Platform.OS === "android" ? "bg-thread-canvas" : "bg-screen")}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${gt`Task plan`}, ${title}, ${done}/${total}`}
        accessibilityState={{ expanded }}
        className="min-h-11 flex-row items-center gap-2.5 px-4 active:opacity-70"
        onPress={() => {
          void Haptics.selectionAsync().catch(() => undefined);
          setExpanded(!expanded);
        }}
      >
        <StepIcon status={current?.status ?? "completed"} />
        <Text numberOfLines={1} className="min-w-0 flex-1 text-sm text-foreground">
          {title}
        </Text>
        <Text className="text-xs text-foreground-muted">{`${done}/${total}`}</Text>
        <SymbolView
          name={expanded ? "chevron.down" : "chevron.up"}
          size={12}
          tintColorClassName="accent-icon-subtle"
          type="monochrome"
        />
      </Pressable>
      {expanded ? (
        <Animated.View entering={MOTION_ENTER}>
          <ScrollView
            accessibilityLabel={gt`Task plan`}
            contentContainerClassName="gap-2.5 px-4 pb-3"
            keyboardShouldPersistTaps="handled"
            nestedScrollEnabled
            style={{ maxHeight: STEP_LIST_MAX_HEIGHT }}
          >
            {steps.map((step, index) => (
              <View
                key={step.id}
                accessible
                accessibilityLabel={gt`Step ${{ step: index + 1 }} of ${{ total }}: ${{ text: step.text }}, ${{ state: stateLabel(step.status) }}`}
                className="flex-row items-start gap-2.5"
              >
                <View className="h-5 justify-center">
                  <StepIcon status={step.status} />
                </View>
                <Text
                  className={cn(
                    "min-w-0 flex-1 text-sm leading-5",
                    step.status === "running" ? "text-foreground" : "text-foreground-muted",
                  )}
                >
                  {step.text}
                </Text>
              </View>
            ))}
          </ScrollView>
        </Animated.View>
      ) : null}
    </View>
  );
}
