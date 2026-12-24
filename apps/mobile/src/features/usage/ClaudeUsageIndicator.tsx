import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import {
  type ClaudeAccountUsage,
  claudeAccountText,
  claudeWeeklyReading,
  collectLimitAccounts,
  formatAgo,
  limitAccountsBesideClaude,
  limitMeterLabel,
  selectClaudeUsageAccounts,
  tightestLimitWindow,
} from "@t3tools/shared/usageLimits";
import { useGT } from "gt-react-native";
import { Pressable, useWindowDimensions, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useNowMinuteMs } from "../../lib/clock";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";

const EMPTY: readonly never[] = [];
// Two accounts with names and ages overflow below this width, so they collapse to numbers.
const NARROW_WIDTH = 400;

function accountText(account: ClaudeAccountUsage, now: number, withName: boolean): string {
  return claudeAccountText(account, (checkedAt) => formatAgo(checkedAt, now), withName);
}

/**
 * Weekly use against today's goal for each Claude account, then every other provider's tightest
 * limit, e.g. `Claude 36/60 · Renan 72/80 · Codex 48%`.
 * Reads the provider snapshot itself so a new snapshot re-renders this row, not the composer.
 * Sits on its own row above the composer surface, so it can never crowd the send button.
 */
export function ClaudeUsageIndicator(props: {
  readonly environmentId: EnvironmentId;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const providers = useAtomValue(serverEnvironment.providersValueAtom(props.environmentId));
  const now = useNowMinuteMs();
  const { width } = useWindowDimensions();
  const presentation = useAtomValue(environmentPresentations.presentationsWithProvidersAtom).get(
    props.environmentId,
  );
  const accounts = selectClaudeUsageAccounts({ providers: providers ?? EMPTY, now });
  const others = limitAccountsBesideClaude(
    collectLimitAccounts(presentation ? new Map([[props.environmentId, presentation]]) : new Map()),
  ).flatMap((account) => {
    const tightest = account.limits.unavailable
      ? null
      : tightestLimitWindow(account.limits.windows);
    if (!tightest) return [];
    const driver = PROVIDER_DISPLAY_NAMES[account.driver] ?? String(account.driver);
    return [
      {
        key: account.key,
        label: limitMeterLabel(account, driver),
        driver,
        used: tightest.used,
      },
    ];
  });
  if (accounts.length === 0 && others.length === 0) return null;
  const collapsed = accounts.length + others.length > 1 && width < NARROW_WIDTH;
  const summary = [
    ...accounts.map((account) => accountText(account, now, true)),
    ...others.map((other) => `${other.label} ${other.used}%`),
  ].join(" · ");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Usage limits: ${{ summary }}`}
      accessibilityHint={gt`Opens usage limits`}
      hitSlop={{ top: 8, bottom: 8 }}
      onPress={props.onPress}
      className="mb-1 min-w-0 flex-row items-center gap-1.5 self-start px-3 py-1 active:opacity-60"
    >
      <SymbolView
        name="chart.bar.xaxis"
        size={12}
        tintColorClassName="accent-icon-muted"
        type="monochrome"
      />
      <View className="min-w-0 shrink flex-row items-center gap-1.5">
        {collapsed && accounts.length > 0 ? (
          <Text className="text-xs text-foreground-muted">Claude</Text>
        ) : null}
        {accounts.map((account, index) => (
          <View key={account.instanceId} className="min-w-0 shrink flex-row items-center gap-1.5">
            {index > 0 ? <Text className="text-xs text-foreground-muted">·</Text> : null}
            <Text
              numberOfLines={1}
              className={
                claudeWeeklyReading(account)?.over
                  ? `shrink text-xs tabular-nums text-warning-foreground ${account.stale ? "opacity-60" : ""}`
                  : `shrink text-xs tabular-nums text-foreground-muted ${account.stale ? "opacity-60" : ""}`
              }
            >
              {accountText(account, now, !collapsed)}
            </Text>
          </View>
        ))}
        {others.map((other, index) => (
          <View key={other.key} className="min-w-0 shrink flex-row items-center gap-1.5">
            {accounts.length + index > 0 ? (
              <Text className="text-xs text-foreground-muted">·</Text>
            ) : null}
            <Text numberOfLines={1} className="shrink text-xs tabular-nums text-foreground-muted">
              {`${collapsed ? other.driver : other.label} ${other.used}%`}
            </Text>
          </View>
        ))}
      </View>
    </Pressable>
  );
}
