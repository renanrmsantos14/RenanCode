import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { msg, part, plural } from "gt-i18n";
import { useNavigation } from "nitro-ui-navigation";
import type { StackNavigationProp } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { selectSplitDetail, useSplitRole } from "../../navigation/splitView.ts";
import type { DetailRoutes } from "../../routes.ts";
import { setSubagentsExpanded } from "../../state/subsessions.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { SubagentStatusDot } from "../thread/SubagentMeta.tsx";

export interface SubsessionSubagentsData {
  readonly environmentId: EnvironmentId;
  readonly parentId: ThreadId;
  readonly subagents: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly activeIds: ReadonlyArray<ThreadId>;
  readonly expanded: boolean;
  readonly sidebarPane: boolean;
}

const HEADER_LAYOUT = {
  flexDirection: "row",
  alignItems: "center",
  gap: 6,
  paddingLeft: 32,
  paddingRight: 20,
  height: 36,
} as const;
const ROW_LAYOUT = {
  flexDirection: "row",
  alignItems: "center",
  gap: 10,
  paddingLeft: 44,
  paddingRight: 20,
  height: 40,
} as const;
const SIDEBAR_HEADER_LAYOUT = { ...HEADER_LAYOUT, paddingLeft: 24, paddingRight: 12 } as const;
const SIDEBAR_ROW_LAYOUT = { ...ROW_LAYOUT, paddingLeft: 36, paddingRight: 12 } as const;
const TITLE_LAYOUT = { flex: 1 } as const;

/** The subagents beside a parent's subsessions, in a group of their own. */
export function SubsessionSubagents(props: SubsessionSubagentsData) {
  const theme = useTheme();
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const splitRole = useSplitRole();
  const { subagents, activeIds, expanded, sidebarPane } = props;
  const count = subagents.length;
  const running = activeIds.length;
  const label =
    running > 0
      ? m(msg`Subagents · ${{ count }} · ${{ running }} running`)
      : m(
          msg`${plural(
            { count },
            { one: part`Subagents · ${{ count }}`, other: part`Subagents · ${{ count }}` },
          )}`,
        );
  return (
    <View>
      <Pressable
        onPress={() =>
          setSubagentsExpanded(
            { environmentId: props.environmentId, threadId: props.parentId },
            !expanded,
          )
        }
        layout={sidebarPane ? SIDEBAR_HEADER_LAYOUT : HEADER_LAYOUT}
      >
        <Icon name={expanded ? "chevron.down" : "chevron.right"} size={11} color={theme.muted} />
        <Text fontSize={13} fontWeight="medium" color={theme.muted}>
          {label}
        </Text>
      </Pressable>
      {expanded
        ? subagents.map((shell) => (
            <Pressable
              key={shell.id}
              layout={sidebarPane ? SIDEBAR_ROW_LAYOUT : ROW_LAYOUT}
              onPress={() =>
                selectSplitDetail(navigation, splitRole, "Thread", {
                  environmentId: props.environmentId,
                  threadId: shell.id,
                  title: shell.title,
                  subtitle: "",
                })
              }
            >
              <SubagentStatusDot tone={activeIds.includes(shell.id) ? "working" : "completed"} />
              <View layout={TITLE_LAYOUT}>
                <Text fontSize={14} color={theme.foreground} numberOfLines={1}>
                  {shell.title}
                </Text>
              </View>
            </Pressable>
          ))
        : null}
    </View>
  );
}
