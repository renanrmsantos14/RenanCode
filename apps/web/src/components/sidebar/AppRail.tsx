import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { claudeWeeklyReading, tightestLimitWindow } from "@t3tools/shared/usageLimits";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { CalendarClockIcon, MessagesSquareIcon, WorkflowIcon } from "lucide-react";
import type { MouseEvent as ReactMouseEvent } from "react";

import { isElectron } from "../../env";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import { shortcutLabelForCommand } from "../../keybindings";
import { cn, isMacPlatform } from "../../lib/utils";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { readProjects, readThreadShells } from "../../state/entities";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { sortScopedProjectsForSidebar } from "../Sidebar.logic";
import {
  resolveEnvironmentIdentificationPillLabel,
  useEnvironmentStageLabel,
} from "../SidebarStageBackdrop";
import { T3AppIcon } from "../T3AppIcon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
  useSidebarVisibility,
} from "../ui/sidebar";
import { useUsageLimitAccounts } from "../usage/useUsageLimitAccounts";
import { useWorkflowEnvironmentIds } from "../workflows/useWorkflowEnvironmentIds";
import { MachinesRailItem } from "./MachinesRailItem";
import { isAppModalPage, isSidebarUtilityPage, useNavigateToMainApp } from "./mainAppLocation";
import { SidebarUpdatePill } from "./SidebarUpdatePill";
import { threadsAwaitingUserCountAtom } from "./threadsAwaitingUser";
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

const HOME_PROJECT_NAME = "renancode";

function isHomeProject(project: { title: string; workspaceRoot: string }) {
  const folder = project.workspaceRoot.split(/[\\/]/).findLast((part) => part !== "") ?? "";
  return (
    project.title.toLowerCase() === HOME_PROJECT_NAME || folder.toLowerCase() === HOME_PROJECT_NAME
  );
}

function RailLogo() {
  const gt = useGT();
  const handleNewThread = useNewThreadHandler();
  const stageLabel = useEnvironmentStageLabel();
  const pillLabel =
    useEnvironmentIdentificationMode() === "pill"
      ? resolveEnvironmentIdentificationPillLabel(stageLabel)
      : null;
  const openHomeProject = (event: ReactMouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    // Read at click time so the logo does not re-render on every project or thread change.
    const [project] = sortScopedProjectsForSidebar(
      readProjects().filter(
        (candidate) => candidate.archivedAt == null && isHomeProject(candidate),
      ),
      readThreadShells(),
      "updated_at",
    );
    if (project === undefined) return;
    event.preventDefault();
    void handleNewThread(scopeProjectRef(project.environmentId, project.id));
  };
  const label = gt`New RenanCode thread`;
  return (
    <SharedTooltipTrigger
      render={
        <Link
          aria-label={pillLabel ? `${label} (${pillLabel})` : label}
          className="relative flex size-8 items-center justify-center rounded-md outline-hidden ring-ring focus-visible:ring-2 focus-visible:ring-inset [-webkit-app-region:no-drag]"
          onClick={openHomeProject}
          to="/"
        />
      }
      label={pillLabel ? `${label} · ${pillLabel}` : label}
      side="right"
    >
      <T3AppIcon className="size-7 shrink-0" />
      {pillLabel ? (
        <span
          aria-hidden="true"
          className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full border-2 border-sidebar bg-warning"
          data-environment-identification="dot"
        />
      ) : null}
    </SharedTooltipTrigger>
  );
}

/** Opens the thread list from a utility page; on the main app it collapses or reopens it. */
function ThreadsRailItem({
  active,
  shortcutLabel,
}: {
  readonly active: boolean;
  readonly shortcutLabel: string | null;
}) {
  const gt = useGT();
  const { setOpen, toggleSidebar } = useSidebar();
  const sidebarOpen = useSidebarVisibility();
  const navigateToMainApp = useNavigateToMainApp();
  const awaiting = useAtomValue(threadsAwaitingUserCountAtom);
  const label =
    awaiting > 0 ? `${gt`Threads`} · ${gt`${{ count: awaiting }} waiting on you`}` : gt`Threads`;
  const handleClick = () => {
    if (active) {
      toggleSidebar();
      return;
    }
    setOpen(true);
    void navigateToMainApp();
  };
  return (
    <SidebarMenuItem className="shrink-0">
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton
            aria-label={label}
            aria-pressed={active && sidebarOpen}
            data-rail-threads=""
            isActive={active}
            onClick={handleClick}
            size="icon"
          >
            <MessagesSquareIcon />
          </SidebarMenuButton>
        }
        label={shortcutLabel ? `${label} (${shortcutLabel})` : label}
        side="right"
      />
      {awaiting > 0 ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-3xs leading-none font-medium text-primary-foreground tabular-nums ring-2 ring-sidebar"
          data-rail-threads-count=""
        >
          {awaiting > 9 ? "9+" : awaiting}
        </span>
      ) : null}
    </SidebarMenuItem>
  );
}

/** A 52px column of destinations at the far left; it stays when the thread sidebar collapses. */
export function AppRail() {
  const gt = useGT();
  const navigate = useNavigate();
  const { isMobile } = useSidebar();
  const items = useUtilityNavItems();
  const workflowsReachable = useWorkflowEnvironmentIds().length > 0;
  const pathname = useLocation({ select: (location) => location.pathname });
  const environmentId = usePrimaryEnvironmentId();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const shortcutLabel = shortcutLabelForCommand(keybindings, "sidebar.toggle", {
    context: { usagePageOpen: pathname === "/usage" },
  });
  const isMacosDesktop = isElectron && isMacPlatform(navigator.platform);
  const extraItems: UtilityNavItem[] = [
    ...(workflowsReachable
      ? [
          {
            key: "workflows" as const,
            icon: <WorkflowIcon />,
            label: gt`Workflows`,
            route: "/workflows",
            onClick: () => void navigate({ to: "/workflows" }),
          },
        ]
      : []),
    {
      key: "scheduledTasks",
      icon: <CalendarClockIcon />,
      label: gt`Scheduled tasks`,
      route: "/settings/scheduled-tasks",
      onClick: () => void navigate({ to: "/settings/scheduled-tasks" }),
    },
  ];
  const isActive = (item: UtilityNavItem) => {
    if (item.key === "settings" && pathname.startsWith("/settings/scheduled-tasks")) return false;
    return pathname === item.route || pathname.startsWith(`${item.route}/`);
  };
  const main = [
    ...items.filter((item) => item.key !== "settings" && item.key !== "usage"),
    ...extraItems,
  ];
  const usage = items.find((item) => item.key === "usage");
  const settings = items.find((item) => item.key === "settings");
  const threadsActive = !isSidebarUtilityPage(pathname) && !isAppModalPage(pathname);
  const logo = <RailLogo />;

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
      <div className="min-h-0 w-full flex-1 overflow-y-auto pt-1">
        <SidebarMenu className="items-center">
          <ThreadsRailItem active={threadsActive} shortcutLabel={shortcutLabel} />
          {main.map((item) => (
            <RailItem key={item.key} item={item} active={isActive(item)} />
          ))}
        </SidebarMenu>
      </div>
      <SidebarMenu className="mb-3 shrink-0 items-center">
        <SidebarUpdatePill rail />
        <MachinesRailItem />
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
