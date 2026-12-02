import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import { useMemo } from "react";

import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";

export function useThreadListV2ShelfPreferences() {
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const loaded = AsyncResult.isSuccess(preferencesResult);
  const snoozedShelfExpanded =
    loaded && preferencesResult.value.threadListSnoozedShelfExpanded === true;
  const settledShelfExpanded =
    loaded && preferencesResult.value.threadListSettledShelfExpanded === true;
  const projectFoldersEnabled =
    loaded && preferencesResult.value.threadListProjectFoldersEnabled === true;
  // Folders already separate the work, so they replace the Working shelf, as on the web.
  const workingShelfEnabled =
    loaded && !projectFoldersEnabled && preferencesResult.value.workingShelfEnabled !== false;
  const collapsedProjectFolders = loaded
    ? preferencesResult.value.threadListCollapsedProjectFolders
    : undefined;
  const collapsedProjectFolderKeys = useMemo(
    () => new Set(collapsedProjectFolders ?? []),
    [collapsedProjectFolders],
  );
  const workingShelfExpanded =
    loaded && preferencesResult.value.threadListWorkingShelfExpanded === true;

  // Transforms read optimistic state so same-frame presses toggle twice.
  const toggleSnoozedShelf = () => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListSnoozedShelfExpanded: current.threadListSnoozedShelfExpanded !== true,
      }),
    });
  };
  const toggleSettledShelf = () => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListSettledShelfExpanded: current.threadListSettledShelfExpanded !== true,
      }),
    });
  };
  const toggleWorkingShelf = () => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => ({
        threadListWorkingShelfExpanded: current.threadListWorkingShelfExpanded !== true,
      }),
    });
  };

  const toggleProjectFolder = (key: string) => {
    if (!loaded) return;
    void savePreferences({
      transform: (current) => {
        const collapsed = current.threadListCollapsedProjectFolders ?? [];
        return {
          threadListCollapsedProjectFolders: collapsed.includes(key)
            ? collapsed.filter((candidate) => candidate !== key)
            : [...collapsed, key],
        };
      },
    });
  };

  return {
    loaded,
    projectFoldersEnabled,
    collapsedProjectFolderKeys,
    toggleProjectFolder,
    settledShelfExpanded,
    snoozedShelfExpanded,
    workingShelfEnabled,
    workingShelfExpanded,
    toggleSettledShelf,
    toggleSnoozedShelf,
    toggleWorkingShelf,
  } as const;
}
