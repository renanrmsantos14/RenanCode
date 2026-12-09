import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { claudeWeeklyReading, tightestLimitWindow } from "@t3tools/shared/usageLimits";
import { Link, useLocation } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { isElectron } from "../../env";
import { shortcutLabelForCommand } from "../../keybindings";
import { cn, isMacPlatform } from "../../lib/utils";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { T3AppIcon } from "../T3AppIcon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
  useSidebar,
} from "../ui/sidebar";
import { useUsageLimitAccounts } from "../usage/useUsageLimitAccounts";
import { useUtilityNavItems, type UtilityNavItem } from "./utilityNavItems";

const RING_RADIUS = 9;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

/** The tightest weekly reading across the environment's accounts, or null without data. */
function useUsedPercent(environmentId: EnvironmentId): number | null {
  const { claudeAccounts, otherAccounts } = useUsageLimitAccounts(environmentId);
  const claudeUsed = claudeAccounts.flatMap((account) => {
    const reading = claudeWeeklyReading(account);
    return reading ? [reading.used] : [];
  });
  const otherUsed = otherAccounts.flatMap((account) => {
    if (account.limits.unavailable) return [];
    const tightest = tightestLimitWindow(account.limits.windows);
    return tightest ? [tightest.used] : [];
  });
  const all = [...claudeUsed, ...otherUsed];
  return all.length === 0 ? null : Math.max(...all);
}

function UsageRing({ used }: { readonly used: number }) {
  const clamped = Math.min(100, Math.max(0, used));
  return (
    <svg
      aria-hidden="true"
      className={cn("size-5", clamped >= 90 && "text-warning-foreground")}
      viewBox="0 0 24 24"
    >
      <circle
        cx="12"
        cy="12"
        r={RING_RADIUS}
        fill="none"
        stroke="currentColor"
        strokeOpacity="0.2"
        strokeWidth="3"
      />
      <circle
        cx="12"
        cy="12"
        r={RING_RADIUS}
        fill="none"
        stroke="currentColor"
        strokeDasharray={`${(RING_CIRCUMFERENCE * clamped) / 100} ${RING_CIRCUMFERENCE}`}
        strokeLinecap="round"
        strokeWidth="3"
        transform="rotate(-90 12 12)"
      />
    </svg>
  );
}

function RailItem({
  item,
  active,
  label: labelOverride,
  icon: iconOverride,
}: {
  readonly item: UtilityNavItem;
  readonly active: boolean;
  readonly label?: string;
  readonly icon?: UtilityNavItem["icon"];
}) {
  const label = labelOverride ?? item.label;
  const icon = iconOverride ?? item.icon;
  return (
    <SidebarMenuItem className="shrink-0">
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton
            aria-current={active ? "page" : undefined}
            aria-label={label}
            isActive={active}
            onClick={item.onClick}
            size="icon"
          >
            {icon}
          </SidebarMenuButton>
        }
        label={label}
        side="right"
      />
    </SidebarMenuItem>
  );
}

function UsageRailItem({
  item,
  active,
  environmentId,
}: {
  readonly item: UtilityNavItem;
  readonly active: boolean;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const usedPercent = useUsedPercent(environmentId);
  if (usedPercent === null) return <RailItem item={item} active={active} />;
  return (
    <RailItem
      item={item}
      active={active}
      label={gt`Usage limits: ${{ summary: `${usedPercent}%` }}`}
      icon={<UsageRing used={usedPercent} />}
    />
  );
}

/** A 52px column of destinations at the far left; it stays when the thread sidebar collapses. */
export function AppRail() {
  const gt = useGT();
  const { isMobile } = useSidebar();
  const items = useUtilityNavItems();
  const pathname = useLocation({ select: (location) => location.pathname });
  const environmentId = usePrimaryEnvironmentId();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const shortcutLabel = shortcutLabelForCommand(keybindings, "sidebar.toggle", {
    context: { usagePageOpen: pathname === "/usage" },
  });
  const isMacosDesktop = isElectron && isMacPlatform(navigator.platform);
  const isActive = (item: UtilityNavItem) =>
    pathname === item.route || pathname.startsWith(`${item.route}/`);
  const main = items.filter((item) => item.key !== "settings" && item.key !== "usage");
  const usage = items.find((item) => item.key === "usage");
  const settings = items.find((item) => item.key === "settings");

  const logo = (
    <Link
      aria-label={gt`New RenanCode thread`}
      className="flex size-8 items-center justify-center rounded-md outline-hidden ring-ring focus-visible:ring-2 focus-visible:ring-inset [-webkit-app-region:no-drag]"
      to="/"
    >
      <T3AppIcon className="size-7 shrink-0" />
    </Link>
  );

  if (isMobile) return null;

  return (
    <nav
      aria-label={gt`Navigation`}
      className="fixed inset-y-0 left-0 z-20 flex w-13 flex-col items-center border-r border-sidebar-border bg-sidebar text-sidebar-foreground"
      data-app-rail=""
    >
      {/* The traffic lights sit over this strip on macOS, so it stays empty there. */}
      <div
        className={cn(
          "flex h-[var(--workspace-topbar-height)] w-full shrink-0 items-center justify-center",
          isElectron && "drag-region",
        )}
      >
        {isMacosDesktop ? null : logo}
      </div>
      {isMacosDesktop ? <div className="flex shrink-0 justify-center pb-2">{logo}</div> : null}
      <SidebarMenu className="mt-1 min-h-0 flex-1 items-center overflow-y-auto">
        {main.map((item) => (
          <RailItem key={item.key} item={item} active={isActive(item)} />
        ))}
      </SidebarMenu>
      <SidebarMenu className="mb-3 shrink-0 items-center">
        <SidebarMenuItem className="shrink-0">
          <SharedTooltipTrigger
            render={<SidebarTrigger aria-label={gt`Toggle main sidebar`} />}
            label={
              shortcutLabel
                ? gt`Toggle main sidebar (${{ shortcut: shortcutLabel }})`
                : gt`Toggle main sidebar`
            }
            side="right"
          />
        </SidebarMenuItem>
        {usage ? (
          environmentId === null ? (
            <RailItem item={usage} active={isActive(usage)} />
          ) : (
            <UsageRailItem item={usage} active={isActive(usage)} environmentId={environmentId} />
          )
        ) : null}
        {settings ? <RailItem item={settings} active={isActive(settings)} /> : null}
      </SidebarMenu>
    </nav>
  );
}
