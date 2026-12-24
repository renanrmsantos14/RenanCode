import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { TextInput, View } from "react-native";
import Animated from "react-native-reanimated";

import { AppText as Text } from "../../components/ui/AppText";
import { MOTION_ENTER, MOTION_EXIT } from "../../lib/motion";
import { ListChoiceRow as SettingsChoiceRow } from "../../components/ui/ListChoiceRow";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentsWithScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

/** One group per connected machine, since each machine's own settings decide. */
export function ClaudeCloudSection() {
  const gt = useGT();
  const { environments } = useEnvironments();
  const connected = environments.filter(
    (environment) => environment.connection.phase === "connected" && environment.serverConfig,
  );
  const writable = useEnvironmentsWithScope(connected, AuthSettingsWriteScope);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "claude cloud settings update",
    reportFailure: true,
  });
  if (connected.length === 0) return null;
  return (
    <View className="gap-3">
      {connected.map((environment) => {
        const config = environment.serverConfig;
        if (!config) return null;
        const settings = config.settings;
        const policy = config.managedPolicy;
        const locked = (path: string) =>
          isManagedSettingPath(policy, path) || !writable.has(environment.environmentId);
        const saved = settings.claudeCloudExtraRepositories.join(", ");
        const commitRepositories = (value: string) => {
          const next = value
            .split(",")
            .map((entry) => entry.trim())
            .filter((entry) => entry.length > 0);
          if (next.join(", ") !== saved) {
            void updateSettings({
              environmentId: environment.environmentId,
              input: { patch: { claudeCloudExtraRepositories: next } },
            });
          }
        };
        return (
          <View key={environment.environmentId} className="gap-3">
            <SettingsSection
              title={
                connected.length === 1
                  ? gt`Beta: Claude cloud sessions`
                  : gt`Beta: Claude cloud sessions · ${{ label: environment.label }}`
              }
            >
              <SettingsSwitchRow
                icon="cloud"
                label={gt`Claude cloud sessions`}
                subtitle={gt`Show this machine's Claude Code cloud sessions (claude.ai/code) in the project of the same GitHub repository, read-only. Uses the Claude CLI login here and an undocumented API that may change.`}
                value={settings.claudeCloudSessionsEnabled}
                disabled={locked("claudeCloudSessionsEnabled")}
                onValueChange={(value) =>
                  void updateSettings({
                    environmentId: environment.environmentId,
                    input: { patch: { claudeCloudSessionsEnabled: value } },
                  })
                }
              />
              {settings.claudeCloudSessionsEnabled ? (
                <Animated.View entering={MOTION_ENTER} exiting={MOTION_EXIT}>
                  <SettingsSwitchRow
                    icon="bolt.circle"
                    label={gt`Route tasks automatically`}
                    subtitle={gt`When a new task is set to Automatic, Claude drafts go to a cloud session if the task does not need this machine. Sending waits up to 15 seconds for the check.`}
                    value={settings.claudeCloudAutoRouting}
                    disabled={locked("claudeCloudAutoRouting")}
                    onValueChange={(value) =>
                      void updateSettings({
                        environmentId: environment.environmentId,
                        input: { patch: { claudeCloudAutoRouting: value } },
                      })
                    }
                  />
                  <ExtraRepositoriesField
                    // Remount on a saved change so the draft follows the server value.
                    key={saved}
                    saved={saved}
                    disabled={locked("claudeCloudExtraRepositories")}
                    onCommit={commitRepositories}
                  />
                </Animated.View>
              ) : null}
            </SettingsSection>
            {isManagedSettingPath(policy, "claudeCloudSessionsEnabled") ? (
              <Text className="px-2 text-sm text-foreground-muted">
                {gt`Managed by ${{ organization: policy?.organization }}.`}
              </Text>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

function ExtraRepositoriesField(props: {
  readonly saved: string;
  readonly disabled: boolean;
  readonly onCommit: (value: string) => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState(props.saved);
  return (
    <View className="gap-2 border-t border-border-subtle bg-grouped-card px-4 py-3">
      <Text className="text-foreground">{gt`Extra repositories`}</Text>
      <TextInput
        accessibilityLabel={gt`Extra repositories for cloud sessions`}
        placeholder="owner/name, owner/other"
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        importantForAutofill="no"
        returnKeyType="done"
        editable={!props.disabled}
        value={draft}
        onChangeText={setDraft}
        // Done blurs a single-line field, so committing on blur alone saves once.
        onBlur={() => props.onCommit(draft)}
        className="rounded-lg bg-background px-3 py-2 text-foreground"
      />
      <Text className="text-sm text-foreground-muted">
        {gt`GitHub repositories cloned next to the project in every new cloud session, separated by commas (owner/name). Use it for shared instructions or skills the session should load.`}
      </Text>
    </View>
  );
}

const LOAD_PREFERENCES = [
  { value: 100, label: msg("Prefer") },
  { value: 50, label: msg({ context: "load balancing preference" })`Normal` },
  { value: 25, label: msg("Less often") },
  { value: 0, label: msg("Manual only") },
] as const;

function loadPreferenceForWeight(weight: number | undefined): number {
  if (weight === undefined || weight === 50) return 50;
  if (weight === 0) return 0;
  return weight < 50 ? 25 : 100;
}

/** Device-local: the weights live on this phone and only steer where new tasks start. */
export function LoadBalancingSection() {
  const gt = useGT();
  const m = useMessages();
  const { environments } = useEnvironments();
  const machines = environments.filter(
    (environment) => environment.connection.phase === "connected",
  );
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const ready = AsyncResult.isSuccess(preferencesResult) && !preferencesResult.waiting;
  const preferences = AsyncResult.isSuccess(preferencesResult) ? preferencesResult.value : null;
  const enabled = preferences?.loadBalancingEnabled === true;
  // Kept while enabled, so a machine going offline never hides how to turn it off.
  if (machines.length < 2 && !enabled) return null;
  const weights = preferences?.loadBalancingWeights ?? {};
  return (
    <View className="gap-3">
      <SettingsSection title={gt`Load balancing`}>
        <SettingsSwitchRow
          icon="arrow.left.arrow.right"
          label={gt`Automatically balance load`}
          value={enabled}
          disabled={!ready}
          onValueChange={(value) => void savePreferences({ loadBalancingEnabled: value })}
        />
      </SettingsSection>
      <Text className="px-2 text-sm text-foreground-muted">
        <T>
          New threads in shared projects start on the machine with the most free CPU and memory,
          weighted by each machine's preference.
        </T>
      </Text>
      {enabled
        ? machines.map((environment) => {
            const selected = loadPreferenceForWeight(weights[environment.environmentId]);
            return (
              <SettingsSection key={environment.environmentId} title={environment.label}>
                {LOAD_PREFERENCES.map((choice, index) => (
                  <SettingsChoiceRow
                    key={choice.value}
                    label={m(choice.label)}
                    selected={selected === choice.value}
                    separated={index > 0}
                    disabled={!ready}
                    onPress={() =>
                      // Read the stored weights at write time so quick taps on two machines both land.
                      void savePreferences({
                        transform: (current) => ({
                          loadBalancingWeights: {
                            ...current.loadBalancingWeights,
                            [environment.environmentId]: choice.value,
                          },
                        }),
                      })
                    }
                  />
                ))}
              </SettingsSection>
            );
          })
        : null}
    </View>
  );
}
