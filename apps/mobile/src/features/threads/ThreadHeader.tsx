import { useNavigation } from "@react-navigation/native";
import type { PullRequestChecksState, ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope, EnvironmentId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarMenu } from "../../components/ui/AppBar.types";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import type { ThreadInspectorMode } from "./thread-inspector-navigation";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import {
  threadTerminalMenu,
  useThreadGitMenuDefinition,
  type ThreadGitControlsProps,
} from "./ThreadGitControls";
import { useThreadHeaderIsFloating } from "./thread-floating-header";
import { ThreadGlassBar } from "./ThreadGlassBar";
import { useCanShareWithGuest } from "./useCanShareWithGuest";

export function ThreadHeader(props: {
  readonly title: string;
  readonly subtitle: string;
  readonly subtitleAccent?: boolean;
  /** The floating glass bar: the subtitle a screen reader hears, with the checks it draws as a mark. */
  readonly spokenSubtitle?: string;
  readonly checks?: PullRequestChecksState | null;
  readonly gitControls: ThreadGitControlsProps;
  readonly onReturnToThread?: () => void;
  readonly draft?: boolean;
  readonly hasThreadCwd: boolean;
  readonly cwd: string | null;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
  /** A created thread, which can be shared with a guest. */
  readonly threadRef?: ScopedThreadRef | null;
  readonly hasSubagents?: boolean;
  readonly onOpenAgentsInspector?: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const goBack = useWorkspaceBackNavigation();
  const { toggleAuxiliaryPane, layout } = useAdaptiveWorkspaceLayout();
  // A phone's bar keeps only Git beside the title; a split view has room for the rest.
  const compact = !layout.usesSplitView;
  const floating = useThreadHeaderIsFloating();
  const { panes } = useWorkspacePaneState();
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminal = threadTerminalMenu(props.gitControls, m);
  const terminalMenu = terminal && { ...terminal, overflow: compact };
  const environmentId = EnvironmentId.make(String(props.gitControls.environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const filesVisible = props.inspectorMode === "files" && panes.auxiliaryPaneVisible;
  const navigation = useNavigation();
  const threadRef = props.threadRef ?? null;
  const canShareWithGuest = useCanShareWithGuest(threadRef?.environmentId ?? null);
  const agentsVisible = props.inspectorMode === "agents" && panes.auxiliaryPaneVisible;
  const actions: AppBarAction[] = [
    ...(props.hasSubagents && props.onOpenAgentsInspector
      ? [
          {
            accessibilityLabel: gt`Agents`,
            icon: "person.2",
            selected: agentsVisible,
            separateBackground: false,
            overflowOnly: compact,
            onPress: agentsVisible ? toggleAuxiliaryPane : props.onOpenAgentsInspector,
          } satisfies AppBarAction,
        ]
      : []),
    ...(props.hasThreadCwd
      ? [
          {
            accessibilityLabel: filesVisible ? gt`Close files` : gt`Open files`,
            icon: "folder",
            selected: filesVisible,
            disabled: !props.gitControls.canOpenFiles,
            separateBackground: false,
            overflowOnly: compact,
            onPress: filesVisible ? toggleAuxiliaryPane : props.onOpenFilesInspector,
          } satisfies AppBarAction,
        ]
      : []),
    ...(threadRef !== null && canShareWithGuest
      ? [
          {
            accessibilityLabel: gt`Share with guest`,
            icon: "person.badge.plus",
            separateBackground: false,
            overflowOnly: true,
            onPress: () => navigation.navigate("ThreadGuestShare", threadRef),
          } satisfies AppBarAction,
        ]
      : []),
  ];
  if (props.cwd && serverConfig?.availableEditors.includes("devin")) {
    actions.push({
      accessibilityLabel: gt`Open in ${{ editor: "Devin" }}`,
      icon: "desktopcomputer",
      subtitle: serverConfig.environment.label,
      overflowOnly: true,
      disabled: !canOperate,
      onPress: async () => {
        if (!props.cwd || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
          return;
        const result = await openInEditor({
          environmentId,
          input: { cwd: props.cwd, editor: "devin" },
        });
        if (AsyncResult.isFailure(result)) {
          Dialog.alert(gt`Open in ${{ editor: "Devin" }}`, String(Cause.squash(result.cause)));
        }
      },
    });
  }
  if (floating) {
    return (
      <ThreadGlassBar
        title={props.title}
        subtitle={props.subtitle}
        spokenSubtitle={props.spokenSubtitle ?? props.subtitle}
        checks={props.checks ?? null}
        onBack={goBack}
        gitMenu={gitMenu}
        overflowActions={actions}
        overflowMenus={terminalMenu ? [terminalMenu] : []}
      />
    );
  }
  const menus = [gitMenu, terminalMenu].filter((menu): menu is AppBarMenu => menu !== null);

  return (
    <AppBar
      title={props.title}
      subtitle={props.subtitle}
      subtitleAccent={props.subtitleAccent}
      onBackToList={goBack}
      backInSplitView={
        props.onReturnToThread
          ? {
              accessibilityLabel: gt`Return to chat`,
              icon: "chevron.left",
              onPress: props.onReturnToThread,
            }
          : undefined
      }
      actions={actions}
      menus={menus}
      hideBottomBorder
    />
  );
}
