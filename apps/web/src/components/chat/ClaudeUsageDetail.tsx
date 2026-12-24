import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ProviderConsumeResetCreditInput,
  ServerProviderResetCredits,
} from "@t3tools/contracts/providerUsageLimits";
import { useAtomValue } from "@effect/atom-react";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  type ClaudeAccountUsage,
  limitInstanceName,
  claudeUsageStatusText,
  claudeUsageValueText,
  claudeVerdictText,
  claudeWindowsText,
  forecastWarningText,
  weeklyBarLabel,
  claudeWeeklyReading,
  collectLimitAccounts,
  type LimitAccount,
  limitAccountsBesideClaude,
  exhaustionForecast,
  USAGE_GOAL_TIME_ZONE,
  type ResetCreditChoice,
} from "@t3tools/shared/usageLimits";
import {
  collectLimitNotices,
  formatDuration,
  limitsNotice,
  resetCreditChoices,
} from "@t3tools/shared/usageLimitsCopy";
import { T, useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { ensureLocalApi } from "../../localApi";
import { usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { environmentPresentations } from "../../state/presentation";
import { useEnvironmentScope } from "../../state/session";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { providerClients } from "../settings/providerDriverMeta";
import { RedactedSensitiveText } from "../settings/RedactedSensitiveText";
import { Button } from "../ui/button";
import { LimitWindows } from "../usage/UsageLimits";
import { PROVIDER_PRESENTATION } from "../usage/usageProviders";

export interface ResetCreditTarget {
  readonly environmentId: EnvironmentId;
  readonly choice: ResetCreditChoice;
}

function AccountName({ label }: { readonly label: string }) {
  const gt = useGT();
  return label.includes("@") ? (
    <RedactedSensitiveText
      key={label}
      value={label}
      ariaLabel={gt`Toggle account label visibility`}
      revealTooltip={gt`Click to reveal account`}
      hideTooltip={gt`Click to hide account`}
      className="max-w-full truncate align-bottom font-sans text-xs leading-normal"
    />
  ) : (
    label
  );
}

/** Fills from 0% as usage; the tick marks today's goal. */
export function UsageBar({
  used,
  goal,
  over,
  color,
  label,
  className,
}: {
  readonly used: number;
  readonly goal: number | null;
  readonly over: boolean;
  readonly color: string;
  readonly label: string;
  readonly className?: string;
}) {
  return (
    <span
      role="img"
      aria-label={label}
      className={cn("relative block h-1.5 rounded-full bg-muted-foreground/20", className)}
    >
      {used > 0 ? (
        <span
          className={cn("absolute inset-y-0 left-0 rounded-full", over && "bg-warning")}
          style={{ width: `max(${used}%, 6px)`, ...(over ? {} : { backgroundColor: color }) }}
        />
      ) : null}
      {goal !== null ? (
        <span
          aria-hidden
          className="absolute -top-[3px] h-[calc(100%+6px)] w-px -translate-x-1/2 bg-foreground/60"
          style={{ left: `${goal}%` }}
        />
      ) : null}
    </span>
  );
}

function CreditsRow({
  credits,
  input,
  now,
  canManage,
  onUse,
}: {
  readonly credits: ServerProviderResetCredits;
  readonly input: ProviderConsumeResetCreditInput;
  readonly now: number;
  readonly canManage: boolean;
  readonly onUse: (choice: ResetCreditChoice) => void;
}) {
  const messages = useMessages();
  if (credits.availableCount === 0) return null;
  return (
    <>
      {resetCreditChoices(credits, input, now, true, messages).map((choice) => (
        <div
          key={choice.key}
          className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground"
        >
          <span className="tabular-nums">{choice.summary}</span>
          {choice.availableCount > 0 ? (
            <Button size="xs" variant="outline" disabled={!canManage} onClick={() => onUse(choice)}>
              {choice.actionLabel}
            </Button>
          ) : null}
        </div>
      ))}
    </>
  );
}

function ClaudeAccountBlock({
  account,
  now,
  canManage,
  onRedeem,
}: {
  readonly account: ClaudeAccountUsage;
  readonly now: number;
  readonly canManage: boolean;
  readonly onRedeem: (choice: ResetCreditChoice) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const color =
    normalizeProviderAccentColor(account.accentColor) ?? PROVIDER_PRESENTATION.claude.color;
  const reading = claudeWeeklyReading(account);
  const { weekly } = account;
  const verdict = reading ? claudeVerdictText(reading) : null;
  const forecastWarning = forecastWarningText(
    weekly ? exhaustionForecast(weekly, now) : undefined,
    (at) =>
      formatUpcomingTimestamp(
        new Date(at).toISOString(),
        timestampFormat,
        now,
        USAGE_GOAL_TIME_ZONE,
      ),
  );
  const resetsAt = weekly?.resetsAt ? Date.parse(weekly.resetsAt) : Number.NaN;
  return (
    <section className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="min-w-0 truncate text-xs font-medium text-foreground">
          <AccountName label={account.label} />
        </h3>
        {verdict ? (
          <span
            className={cn(
              "shrink-0 text-xs tabular-nums",
              reading?.over ? "text-warning-foreground" : "text-muted-foreground",
            )}
          >
            {verdict}
          </span>
        ) : null}
      </div>
      {weekly && reading ? (
        <>
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <UsageBar
                used={reading.used}
                goal={reading.goal}
                over={reading.over}
                color={color}
                label={weeklyBarLabel(reading)}
              />
            </div>
            <span className="shrink-0 text-xs text-foreground tabular-nums">
              {claudeUsageValueText(reading)}
            </span>
          </div>
          {Number.isFinite(resetsAt) && weekly.resetsAt ? (
            <span className="text-xs text-muted-foreground">
              {resetsAt > now
                ? gt`Resets ${{
                    time: formatUpcomingTimestamp(
                      weekly.resetsAt,
                      timestampFormat,
                      now,
                      USAGE_GOAL_TIME_ZONE,
                    ),
                  }} · in ${{ duration: formatDuration(resetsAt - now, messages) }}`
                : gt`Resets ${{
                    time: formatUpcomingTimestamp(
                      weekly.resetsAt,
                      timestampFormat,
                      now,
                      USAGE_GOAL_TIME_ZONE,
                    ),
                  }}`}
            </span>
          ) : null}
          {forecastWarning ? (
            <span className="text-xs text-warning-foreground">{forecastWarning}</span>
          ) : null}
        </>
      ) : (
        <span className="text-xs text-muted-foreground">
          <T>No weekly reading yet</T>
        </span>
      )}
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs tabular-nums">
        <span className="text-muted-foreground">{claudeWindowsText(account)}</span>
        <span className={account.stale ? "text-warning-foreground" : "text-muted-foreground"}>
          {claudeUsageStatusText(account, now)}
        </span>
      </div>
      {account.limits.resetCredits ? (
        <CreditsRow
          credits={account.limits.resetCredits}
          input={account.resetCreditInput}
          now={now}
          canManage={canManage}
          onUse={onRedeem}
        />
      ) : null}
    </section>
  );
}

function otherAccountLabel(account: LimitAccount): string {
  const driver = providerClients.get(account.driver)?.label ?? String(account.driver);
  const who = limitInstanceName(account, driver);
  return who ? `${driver} · ${who}` : driver;
}

function OtherAccountBlock({
  account,
  now,
  canManage,
  onRedeem,
}: {
  readonly account: LimitAccount;
  readonly now: number;
  readonly canManage: boolean;
  readonly onRedeem: (target: ResetCreditTarget) => void;
}) {
  const messages = useMessages();
  const notice = limitsNotice(account.limits, messages);
  const externalUsage = account.limits.externalUsage;
  const { redeem } = account;
  return (
    <section className="flex min-w-0 flex-col gap-1">
      <h3 className="truncate text-xs font-medium text-foreground">
        <AccountName label={otherAccountLabel(account)} />
        {account.plan ? ` · ${account.plan}` : null}
      </h3>
      {notice ? (
        <span className="text-xs text-muted-foreground">{notice}</span>
      ) : (
        <LimitWindows
          compact
          driver={account.driver}
          accentColor={account.accentColor}
          windows={account.limits.windows}
          now={now}
        />
      )}
      {externalUsage ? (
        <Button
          size="sm"
          variant="link"
          className="self-start"
          onClick={() => void ensureLocalApi().shell.openExternal(externalUsage.url)}
        >
          <T>Manage usage</T>
        </Button>
      ) : null}
      {redeem && account.limits.resetCredits ? (
        <CreditsRow
          credits={account.limits.resetCredits}
          input={redeem.input}
          now={now}
          canManage={canManage}
          onUse={(choice) => onRedeem({ environmentId: redeem.environmentId, choice })}
        />
      ) : null}
    </section>
  );
}

/** Claude accounts first, then the limits of every other provider on the same environment. */
export function ClaudeUsageDetail({
  environmentId,
  accounts,
  now,
  onRedeem,
}: {
  readonly environmentId: EnvironmentId;
  readonly accounts: readonly ClaudeAccountUsage[];
  readonly now: number;
  readonly onRedeem: (target: ResetCreditTarget) => void;
}) {
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const presentation = useAtomValue(environmentPresentations.presentationsWithProvidersAtom).get(
    environmentId,
  );
  const presentations = presentation ? new Map([[environmentId, presentation]]) : new Map();
  const others = limitAccountsBesideClaude(collectLimitAccounts(presentations));
  const messages = useMessages();
  const notices = collectLimitNotices(presentations, messages);
  const sections: ReactNode[] = [];
  for (const account of accounts) {
    sections.push(
      <ClaudeAccountBlock
        key={account.instanceId}
        account={account}
        now={now}
        canManage={canManage}
        onRedeem={(choice) => onRedeem({ environmentId, choice })}
      />,
    );
  }
  for (const account of others) {
    sections.push(
      <OtherAccountBlock
        key={account.key}
        account={account}
        now={now}
        canManage={canManage}
        onRedeem={onRedeem}
      />,
    );
  }
  return (
    <div className="flex max-h-[min(32rem,var(--available-height))] w-full flex-col gap-4 overflow-y-auto py-3">
      {sections}
      {notices.map((notice) => (
        <span key={notice} className="text-xs text-muted-foreground">
          {notice}
        </span>
      ))}
    </div>
  );
}
