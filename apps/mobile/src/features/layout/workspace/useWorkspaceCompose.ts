import { useGT } from "gt-react-native";

import { useStartNewTask } from "../../threads/chatMode";
import { useWorkspaceTabControls } from "./WorkspaceTabsContext";

export function useWorkspaceCompose() {
  const gt = useGT();
  const workspace = useWorkspaceTabControls();
  const startNewTask = useStartNewTask();
  if (!workspace) return null;
  return { label: gt`New chat`, onPress: startNewTask } as const;
}
