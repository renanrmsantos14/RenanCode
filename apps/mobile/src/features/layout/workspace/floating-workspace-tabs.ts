// Keep the native drawing inset out of the visible size and edge margins.
export const FLOATING_TABS = { edge: 16, bottom: 16, gap: 12, shadow: 8 };

// The bar and its New thread button stand taller than a standard FAB: 64dp against 56dp.
export function floatingTabsSize(fabSize: number) {
  return Math.round((fabSize * 8) / 7);
}

export function floatingTabsBarWidth(paneWidth: number, leftInset: number) {
  return paneWidth - (Math.max(leftInset, FLOATING_TABS.edge) - FLOATING_TABS.edge);
}

export function floatingTabsComposePosition(bottomInset: number, size: number, paneWidth?: number) {
  const bottom = bottomInset + FLOATING_TABS.bottom;
  return paneWidth === undefined
    ? ({ right: FLOATING_TABS.edge, bottom } as const)
    : ({
        left: 0,
        width: Math.max(56, size, paneWidth - FLOATING_TABS.edge),
        bottom,
      } as const);
}

export function floatingTabsMetrics(
  count: number,
  scale: number,
  fabSize: number,
  paneWidth?: number,
  fillWidth = false,
  besideFab = true,
) {
  const unit = Math.max(1, scale);
  const size = floatingTabsSize(fabSize);
  const spacing = 2 * FLOATING_TABS.edge + FLOATING_TABS.gap;
  // Share width evenly when space is tight, retaining Android's 48dp touch target.
  const height =
    paneWidth === undefined
      ? size
      : Math.max(48, Math.min(size, (paneWidth - spacing) / (count + 1)));
  const beside = spacing + height;
  const room =
    paneWidth === undefined
      ? count * 60 * unit
      : paneWidth - (besideFab ? beside : 2 * FLOATING_TABS.edge);
  return {
    pill: Math.max(0, fillWidth ? room : Math.min(count * 72 * unit, room)),
    height,
    row: beside + count * 60 * unit,
  };
}
