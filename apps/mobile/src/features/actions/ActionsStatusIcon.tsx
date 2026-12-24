import type { ActionsStatus } from "@t3tools/contracts/actions";

import { SymbolView } from "../../components/ui/AppSymbol";
import { ACTIONS_STATUS_SYMBOLS, ACTIONS_TONE_ACCENT, actionsStatusTone } from "./actionsRun.logic";

/** Static on purpose: a running run is told by its glyph, not by a spinner that repaints. */
export function ActionsStatusIcon(props: {
  readonly status: ActionsStatus;
  readonly size?: number;
}) {
  return (
    <SymbolView
      name={ACTIONS_STATUS_SYMBOLS[props.status]}
      size={props.size ?? 20}
      tintColorClassName={ACTIONS_TONE_ACCENT[actionsStatusTone(props.status)]}
    />
  );
}
