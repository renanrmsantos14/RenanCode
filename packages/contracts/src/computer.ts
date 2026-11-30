import * as Schema from "effect/Schema";

/** Coordinates the `computer_*` tools take and return are in the last screenshot's pixels. */
const ScreenshotX = Schema.Number.annotate({
  description: "X in screenshot pixels (from computer_screenshot), not screen pixels.",
});
const ScreenshotY = Schema.Number.annotate({
  description: "Y in screenshot pixels (from computer_screenshot), not screen pixels.",
});

export const ComputerMouseButton = Schema.Literals(["left", "middle", "right"]);
export type ComputerMouseButton = typeof ComputerMouseButton.Type;

export const ComputerToolScreenshotInput = Schema.Struct({
  display: Schema.optional(
    Schema.String.annotate({ description: "Reserved. Omit; the whole screen is captured." }),
  ),
});

export const ComputerScreenGeometry = Schema.Struct({
  /** The screen's real size, in pixels. */
  screen: Schema.Struct({ width: Schema.Int, height: Schema.Int }),
  /** Screenshot pixels per screen pixel; at most 1. */
  scale: Schema.Number,
});
export type ComputerScreenGeometry = typeof ComputerScreenGeometry.Type;

export const ComputerToolScreenshotResult = Schema.Struct({
  ...ComputerScreenGeometry.fields,
  screenshot: Schema.Struct({
    mimeType: Schema.Literals(["image/jpeg", "image/png"]),
    data: Schema.String,
    width: Schema.Int,
    height: Schema.Int,
  }),
});
export type ComputerToolScreenshotResult = typeof ComputerToolScreenshotResult.Type;

export const ComputerToolClickInput = Schema.Struct({
  x: ScreenshotX,
  y: ScreenshotY,
  button: Schema.optional(ComputerMouseButton.annotate({ description: "Default left." })),
  double: Schema.optional(Schema.Boolean.annotate({ description: "Double-click. Default false." })),
});
export type ComputerToolClickInput = typeof ComputerToolClickInput.Type;

export const ComputerToolTypeInput = Schema.Struct({
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4000)).annotate({
    description:
      "Text typed into the focused field, as if from the keyboard. Use computer_key for shortcuts and Enter.",
  }),
});
export type ComputerToolTypeInput = typeof ComputerToolTypeInput.Type;

export const ComputerToolKeyInput = Schema.Struct({
  combo: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)).annotate({
    description:
      'One key or shortcut, modifiers joined with "+": "enter", "esc", "tab", "ctrl+s", "ctrl+shift+t", "alt+f4", "pagedown".',
  }),
});
export type ComputerToolKeyInput = typeof ComputerToolKeyInput.Type;

export const ComputerToolScrollInput = Schema.Struct({
  x: ScreenshotX,
  y: ScreenshotY,
  dx: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: -50, maximum: 50 })).annotate({
      description: "Wheel clicks right (positive) or left (negative). Default 0.",
    }),
  ),
  dy: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: -50, maximum: 50 })).annotate({
      description: "Wheel clicks down (positive) or up (negative). Default 0.",
    }),
  ),
});
export type ComputerToolScrollInput = typeof ComputerToolScrollInput.Type;

export const ComputerToolCursorInput = Schema.Struct({
  display: Schema.optional(Schema.String.annotate({ description: "Reserved. Omit." })),
});

export const ComputerToolCursorResult = Schema.Struct({
  ...ComputerScreenGeometry.fields,
  /** Pointer position in screenshot pixels. */
  x: Schema.Int,
  y: Schema.Int,
});
export type ComputerToolCursorResult = typeof ComputerToolCursorResult.Type;

export const ComputerToolActionResult = Schema.Struct({
  ...ComputerScreenGeometry.fields,
  done: Schema.String,
});
export type ComputerToolActionResult = typeof ComputerToolActionResult.Type;

export class ComputerToolUnavailableError extends Schema.TaggedError<ComputerToolUnavailableError>()(
  "ComputerToolUnavailableError",
  {
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.reason;
  }
}
