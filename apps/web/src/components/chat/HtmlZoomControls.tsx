import { useGT } from "gt-react";
import { MinusIcon, PlusIcon } from "lucide-react";

import { Button } from "../ui/button";

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 2;
const ZOOM_STEP = 0.25;

/** −, reset-to-100% and + for a rendered HTML page. */
export function HtmlZoomControls(props: {
  readonly zoom: number;
  readonly onZoomChange: (zoom: number) => void;
}) {
  const gt = useGT();
  return (
    <div className="flex shrink-0 items-center" role="group" aria-label={gt`Zoom`}>
      <Button
        aria-label={gt`Zoom out`}
        size="icon-xs"
        variant="ghost-muted"
        disabled={props.zoom <= MIN_ZOOM}
        onClick={() => props.onZoomChange(props.zoom - ZOOM_STEP)}
      >
        <MinusIcon />
      </Button>
      <Button
        aria-label={gt`Reset zoom`}
        className="min-w-11"
        size="xs"
        variant="ghost-muted"
        onClick={() => props.onZoomChange(1)}
      >
        <span className="tabular-nums">{Math.round(props.zoom * 100)}%</span>
      </Button>
      <Button
        aria-label={gt`Zoom in`}
        size="icon-xs"
        variant="ghost-muted"
        disabled={props.zoom >= MAX_ZOOM}
        onClick={() => props.onZoomChange(props.zoom + ZOOM_STEP)}
      >
        <PlusIcon />
      </Button>
    </div>
  );
}
