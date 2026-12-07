import {
  flattenThemeColor,
  isDarkThemeColor,
  themeColorWithAlpha,
  themeColorWithContrast,
  type MobileThemeVariables,
} from "../../../lib/mobileTheme";

// A dark page swallows the native shadow, so the fill alone has to lift the pill off the page
// and off the cards it floats over.
function floatingContainerColor(colors: MobileThemeVariables) {
  const screen = colors["--color-screen"];
  const fill = flattenThemeColor(colors["--color-secondary"], screen);
  if (!isDarkThemeColor(screen)) return fill;
  return themeColorWithContrast(
    fill,
    [screen, flattenThemeColor(colors["--color-grouped-card"], screen)],
    1.25,
  );
}

// The pill itself is transparent; these tint the blur behind it. Like the RenanDock glass, a dark
// pill barely washes the backdrop and leans on a bright rim; a light one needs a milky wash to
// stay legible. The fallback stands in where nothing behind the pill can be blurred.
export function androidFloatingGlassColors(colors: MobileThemeVariables) {
  const surface = floatingContainerColor(colors);
  const dark = isDarkThemeColor(colors["--color-screen"]);
  const edge = dark ? "#ffffff" : "#000000";
  const indicatorColor = themeColorWithAlpha(edge, dark ? 0.14 : 0.07);
  const indicatorSurface = flattenThemeColor(indicatorColor, surface);
  const foreground = colors["--color-secondary-foreground"];
  return {
    containerColor: surface,
    indicatorColor,
    selectedColor: themeColorWithContrast(flattenThemeColor(foreground, indicatorSurface), [
      indicatorSurface,
      surface,
    ]),
    unselectedColor: themeColorWithContrast(flattenThemeColor(foreground, surface), surface),
    blurTint: dark ? ("dark" as const) : ("light" as const),
    tint: themeColorWithAlpha(surface, dark ? 0.12 : 0.6),
    fallback: themeColorWithAlpha(surface, 0.94),
    border: dark ? themeColorWithAlpha("#ffffff", 0.22) : themeColorWithAlpha("#000000", 0.08),
  };
}

export function androidWorkspaceNavigationColors(colors: MobileThemeVariables, rail: boolean) {
  const screen = colors["--color-screen"];
  const header = flattenThemeColor(colors["--color-header"], screen);
  const containerColor = rail
    ? header
    : flattenThemeColor(themeColorWithAlpha(colors["--color-header-foreground"], 0.05), header);
  const indicatorColor = themeColorWithContrast(
    flattenThemeColor(colors["--color-secondary"], containerColor),
    containerColor,
    1.5,
  );
  return {
    containerColor,
    indicatorColor,
    selectedColor: themeColorWithContrast(
      flattenThemeColor(colors["--color-secondary-foreground"], indicatorColor),
      [indicatorColor, containerColor],
    ),
    unselectedColor: flattenThemeColor(colors["--color-header-foreground"], containerColor),
  };
}
