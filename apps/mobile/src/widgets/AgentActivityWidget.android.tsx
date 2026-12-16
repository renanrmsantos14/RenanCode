import { Button, Column, getMaterialColors, Text } from "@expo/ui/jetpack-compose";
import { fillMaxSize, fillMaxWidth, padding, paddingAll } from "@expo/ui/jetpack-compose/modifiers";
import { createWidget, type WidgetEnvironment } from "expo-widgets";

import type { AgentActivityProps } from "./AgentActivity";
import type { WidgetTheme } from "./widgetTheme";

export type AgentActivityWidgetProps = Partial<AgentActivityProps> & {
  readonly theme?: WidgetTheme;
  /** Epoch ms after which in-flight rows render as out of date. */
  readonly staleAt?: number;
};

export function AgentActivityWidget(
  props: AgentActivityWidgetProps,
  environment: WidgetEnvironment,
) {
  "widget";
  // The widget runtime evaluates this function without the app's module scope.
  const mode = props.theme?.mode;
  const appearance =
    mode === "light" || mode === "dark"
      ? mode
      : environment.colorScheme === "dark"
        ? "dark"
        : "light";
  const palette = props.theme?.[appearance];
  const colors = palette
    ? {
        surface: palette.background,
        onSurface: palette.foreground,
        onSurfaceVariant: palette.secondary,
        primary: palette.foreground,
        error: palette.danger,
      }
    : getMaterialColors({ scheme: appearance });
  const muted = colors.onSurfaceVariant;
  // The app only publishes while open; an expiry alarm re-renders this at staleAt.
  const stale = props.staleAt !== undefined && Date.now() >= props.staleAt;
  // oxlint-disable-next-line t3code/no-untranslated-copy -- widget fallback until the app publishes translated text
  const outOfDate = props.text?.outOfDate ?? "Out of date";
  const published = props.activities ?? [];
  // Mirrors hasInFlightAgentRows; widget functions cannot import.
  const activities = stale
    ? published.map((row) =>
        row.phase === "completed" || row.phase === "failed"
          ? row
          : { ...row, phase: "stale" as const, status: outOfDate },
      )
    : published;
  const subtitle = activities.some((row) => row.phase === "stale")
    ? outOfDate
    : (props.subtitle ?? "");
  return (
    // Android lacks widgetURL; one card Button routes taps to the app listener.
    <Button
      colors={{ containerColor: colors.surface }}
      modifiers={[fillMaxSize()]}
      onClick={() => {}}
    >
      <Column modifiers={[fillMaxSize(), paddingAll(14)]}>
        <Text color={colors.onSurface} maxLines={1} style={{ fontSize: 13, fontWeight: "bold" }}>
          {props.title ? `${props.title} · ${subtitle}` : "RenanCode"}
        </Text>
        {activities.length === 0 ? (
          <Text color={muted} maxLines={1} style={{ fontSize: 11 }}>
            {props.title
              ? // oxlint-disable-next-line t3code/no-untranslated-copy -- widget fallback until the app publishes translated text
                (props.text?.noAgentActivity ?? "No agent activity")
              : // oxlint-disable-next-line t3code/no-untranslated-copy -- shown before the app has published anything to translate
                "Open RenanCode to connect"}
          </Text>
        ) : null}
        {activities.map((row) => {
          const attention =
            row.phase === "waiting_for_approval" || row.phase === "waiting_for_input";
          const statusColor =
            row.phase === "failed" ? colors.error : attention ? colors.primary : muted;
          return (
            <Column key={row.deepLink} modifiers={[fillMaxWidth(), padding(0, 6, 0, 0)]}>
              <Text color={colors.onSurface} maxLines={1} style={{ fontSize: 12 }}>
                {row.threadTitle}
              </Text>
              <Text color={statusColor} maxLines={1} style={{ fontSize: 10 }}>
                {`${row.status} · ${row.projectTitle}`}
              </Text>
            </Column>
          );
        })}
      </Column>
    </Button>
  );
}

export default createWidget("AgentActivity", AgentActivityWidget);
