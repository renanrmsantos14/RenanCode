import type {
  ComputerMouseButton,
  ComputerToolUnavailableError,
} from "@t3tools/contracts/computer";
import type * as Effect from "effect/Effect";

export interface ScreenSize {
  readonly width: number;
  readonly height: number;
}

export interface ScreenPoint {
  readonly x: number;
  readonly y: number;
}

export type KeyModifier = "ctrl" | "alt" | "shift" | "super";

/** A parsed shortcut. `key` is a platform-neutral name such as `s`, `enter`, `f4` or `pagedown`. */
export interface KeyCombo {
  readonly modifiers: ReadonlyArray<KeyModifier>;
  readonly key: string;
}

export interface CapturedScreen {
  readonly bytes: Uint8Array;
  readonly mimeType: "image/jpeg" | "image/png";
  readonly width: number;
  readonly height: number;
}

/**
 * One platform's screen and input. Every point is in real screen pixels; the
 * service maps the screenshot space agents see onto it.
 */
export interface ComputerBackend {
  readonly geometry: Effect.Effect<ScreenSize, ComputerToolUnavailableError>;
  /** Captures the whole screen, scaled to fit `target`. */
  readonly screenshot: (
    screen: ScreenSize,
    target: ScreenSize,
  ) => Effect.Effect<CapturedScreen, ComputerToolUnavailableError>;
  readonly click: (
    point: ScreenPoint,
    button: ComputerMouseButton,
    double: boolean,
  ) => Effect.Effect<void, ComputerToolUnavailableError>;
  readonly type: (text: string) => Effect.Effect<void, ComputerToolUnavailableError>;
  readonly key: (combo: KeyCombo) => Effect.Effect<void, ComputerToolUnavailableError>;
  readonly scroll: (
    point: ScreenPoint,
    dx: number,
    dy: number,
  ) => Effect.Effect<void, ComputerToolUnavailableError>;
  readonly cursor: Effect.Effect<ScreenPoint, ComputerToolUnavailableError>;
}

/** Longest screenshot side; larger images cost tokens and models downscale them anyway. */
const MAX_SCREENSHOT_SIDE = 1568;

export interface ScreenshotFit {
  readonly screen: ScreenSize;
  readonly shot: ScreenSize;
  /** Screenshot pixels per screen pixel. */
  readonly scale: number;
}

export function fitScreenshot(screen: ScreenSize, maxSide = MAX_SCREENSHOT_SIDE): ScreenshotFit {
  const scale = Math.min(1, maxSide / Math.max(screen.width, screen.height, 1));
  return {
    screen,
    shot: {
      width: Math.max(1, Math.round(screen.width * scale)),
      height: Math.max(1, Math.round(screen.height * scale)),
    },
    scale,
  };
}

const clamp = (value: number, max: number) => Math.min(Math.max(value, 0), Math.max(max - 1, 0));

export function screenshotToScreen(point: ScreenPoint, fit: ScreenshotFit): ScreenPoint {
  return {
    x: clamp(Math.round(point.x / fit.scale), fit.screen.width),
    y: clamp(Math.round(point.y / fit.scale), fit.screen.height),
  };
}

export function screenToScreenshot(point: ScreenPoint, fit: ScreenshotFit): ScreenPoint {
  return {
    x: clamp(Math.round(point.x * fit.scale), fit.shot.width),
    y: clamp(Math.round(point.y * fit.scale), fit.shot.height),
  };
}

const MODIFIERS: Readonly<Record<string, KeyModifier>> = {
  ctrl: "ctrl",
  control: "ctrl",
  ctl: "ctrl",
  alt: "alt",
  option: "alt",
  opt: "alt",
  shift: "shift",
  super: "super",
  meta: "super",
  cmd: "super",
  command: "super",
  win: "super",
  windows: "super",
};

const KEY_ALIASES: Readonly<Record<string, string>> = {
  return: "enter",
  esc: "escape",
  del: "delete",
  ins: "insert",
  pgup: "pageup",
  pgdn: "pagedown",
  page_up: "pageup",
  page_down: "pagedown",
  arrowup: "up",
  arrowdown: "down",
  arrowleft: "left",
  arrowright: "right",
  spacebar: "space",
  plus: "+",
  minus: "-",
};

const NAMED_KEYS: ReadonlySet<string> = new Set([
  "enter",
  "escape",
  "tab",
  "backspace",
  "delete",
  "insert",
  "space",
  "up",
  "down",
  "left",
  "right",
  "home",
  "end",
  "pageup",
  "pagedown",
  "capslock",
  "printscreen",
  "menu",
  ...Array.from({ length: 24 }, (_, index) => `f${index + 1}`),
]);

const PUNCTUATION = "`-=[]\\;',./+";

/** Parses `ctrl+shift+t`-style combos; returns the reason when it cannot. */
export function parseKeyCombo(combo: string): KeyCombo | { readonly error: string } {
  const trimmed = combo.trim();
  // "ctrl++" names the plus key; split would lose it.
  const parts = trimmed.endsWith("++")
    ? [...trimmed.slice(0, -2).split("+"), "+"]
    : trimmed === "+"
      ? ["+"]
      : trimmed.split("+");
  const tokens = parts.map((part) => part.trim());
  if (tokens.length === 0 || tokens.some((token) => token === "")) {
    return { error: `"${combo}" is not a key combo. Join keys with "+", such as "ctrl+s".` };
  }
  const modifiers: KeyModifier[] = [];
  const keys: string[] = [];
  for (const token of tokens) {
    const lower = token.toLowerCase();
    const modifier = Object.hasOwn(MODIFIERS, lower) ? MODIFIERS[lower] : undefined;
    if (modifier !== undefined && tokens.length > 1) {
      if (!modifiers.includes(modifier)) modifiers.push(modifier);
      continue;
    }
    const key =
      (Object.hasOwn(KEY_ALIASES, lower) ? KEY_ALIASES[lower] : undefined) ??
      (modifier !== undefined ? modifier : lower);
    if (
      NAMED_KEYS.has(key) ||
      /^[a-z0-9]$/.test(key) ||
      (key.length === 1 && PUNCTUATION.includes(key)) ||
      modifier !== undefined
    ) {
      keys.push(key);
      continue;
    }
    return {
      error: `Unknown key "${token}". Use a letter, digit, punctuation, f1-f24, or one of: ${[...NAMED_KEYS].filter((name) => !/^f\d+$/.test(name)).join(", ")}.`,
    };
  }
  if (keys.length !== 1) {
    return {
      error:
        keys.length === 0
          ? `"${combo}" has only modifiers. Add the key, such as "ctrl+s".`
          : `"${combo}" presses ${keys.length} keys at once. Send one key per call, with its modifiers.`,
    };
  }
  return { modifiers, key: keys[0]! };
}
