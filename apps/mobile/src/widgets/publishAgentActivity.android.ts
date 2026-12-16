import { requireOptionalNativeModule } from "expo";
import * as Linking from "expo-linking";
import { AppState } from "react-native";
import type { AgentActivityWidgetProps } from "./AgentActivityWidget.android";
import {
  AGENT_ACTIVITY_WIDGET_STALE_AFTER_MS,
  hasInFlightAgentRows,
} from "./agentActivityWidgetTimeline";

let tapUrl: string | undefined;
let listening = false;
let lastProps: AgentActivityWidgetProps | undefined;

export async function publishAgentActivity(props: AgentActivityWidgetProps) {
  if (!requireOptionalNativeModule("ExpoWidgets")) return;
  lastProps = props;
  const [{ default: widget }, { addUserInteractionListener }] = await Promise.all([
    import("./AgentActivityWidget.android"),
    import("expo-widgets"),
  ]);
  const top = props.activities?.[0];
  tapUrl = Linking.createURL(top ? top.deepLink.replace(/^\//, "") : "");
  if (!listening) {
    // expo-widgets lacks Android widgetURL. Button events need a live JS runtime to open the app.
    listening = true;
    addUserInteractionListener((event) => {
      if (event.source === "AgentActivity" && tapUrl) void Linking.openURL(tapUrl);
    });
    // Publishes only follow phase changes, so restart the stale clock when the app stops updating.
    AppState.addEventListener("change", (state) => {
      if (state === "background" && lastProps) {
        publishAgentActivity(lastProps).catch((error: unknown) => {
          console.warn("Could not update agent activity widget", error);
        });
      }
    });
  }
  const staleAt = hasInFlightAgentRows(props.activities ?? [])
    ? Date.now() + AGENT_ACTIVITY_WIDGET_STALE_AFTER_MS
    : undefined;
  widget.updateSnapshot({ ...props, staleAt });
  // Android lacks timelines; an alarm re-renders the snapshot so it can mark itself stale.
  requireOptionalNativeModule<{ schedule: (name: string, deadlines: number[]) => void }>(
    "T3WidgetExpiry",
  )?.schedule("AgentActivity", staleAt === undefined ? [] : [staleAt]);
}
