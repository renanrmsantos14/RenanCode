import {
  Easing,
  type EntryExitAnimationFunction,
  FadeIn,
  FadeOut,
  type LayoutAnimationFunction,
  ReduceMotion,
  withTiming,
} from "react-native-reanimated";

/**
 * One motion vocabulary for the app. Entering surfaces overshoot slightly; everything
 * that moves in place decelerates; exits are short and never overshoot.
 */
export const MOTION_DURATION = { fast: 180, move: 240, enter: 300, exit: 140 } as const;
export const MOTION_EASE_OUT = Easing.bezier(0.23, 1, 0.32, 1);
export const MOTION_EASE_OVERSHOOT = Easing.bezier(0.2, 0.9, 0.3, 1.15);

/** In-place moves: offsets, widths, indicators that should not bounce. */
export const MOTION_TIMING = {
  duration: MOTION_DURATION.move,
  easing: MOTION_EASE_OUT,
  reduceMotion: ReduceMotion.System,
} as const;
/** Small indicators that slide to a new slot and settle past it. */
export const MOTION_TIMING_OVERSHOOT = {
  duration: MOTION_DURATION.enter,
  easing: MOTION_EASE_OVERSHOOT,
  reduceMotion: ReduceMotion.System,
} as const;

export const MOTION_ENTER = FadeIn.duration(MOTION_DURATION.fast).reduceMotion(ReduceMotion.System);
export const MOTION_EXIT = FadeOut.duration(MOTION_DURATION.exit).reduceMotion(ReduceMotion.System);

function overshootEnter(from: {
  translateY: number;
  scale: number;
  duration: number;
}): EntryExitAnimationFunction {
  return () => {
    "worklet";
    const timing = {
      duration: from.duration,
      easing: Easing.bezier(0.2, 0.9, 0.3, 1.15),
      reduceMotion: ReduceMotion.System,
    };
    return {
      initialValues: {
        opacity: 0,
        transform: [{ translateY: from.translateY }, { scale: from.scale }],
      },
      animations: {
        opacity: withTiming(1, { ...timing, easing: Easing.out(Easing.quad) }),
        transform: [{ translateY: withTiming(0, timing) }, { scale: withTiming(1, timing) }],
      },
    };
  };
}

/** Cards and bars that arrive from below. */
export const MOTION_ENTER_UP = overshootEnter({
  translateY: 12,
  scale: 1,
  duration: MOTION_DURATION.enter,
});
/** Small opaque surfaces that pop into place: chips, empty-state marks. Not for glass views. */
export const MOTION_POP_IN = overshootEnter({
  translateY: 0,
  scale: 0.9,
  duration: MOTION_DURATION.enter,
});
/** New message rows: rise 8px and scale .97 to rest, with a slight overshoot. */
export const MOTION_MESSAGE_ENTER = overshootEnter({ translateY: 8, scale: 0.97, duration: 280 });

/** Rows and sections that make room for a neighbor; decelerates instead of the linear default. */
export const MOTION_LAYOUT: LayoutAnimationFunction = (values) => {
  "worklet";
  const timing = {
    duration: 240,
    easing: Easing.bezier(0.23, 1, 0.32, 1),
    reduceMotion: ReduceMotion.System,
  };
  return {
    initialValues: {
      originX: values.currentOriginX,
      originY: values.currentOriginY,
      width: values.currentWidth,
      height: values.currentHeight,
    },
    animations: {
      originX: withTiming(values.targetOriginX, timing),
      originY: withTiming(values.targetOriginY, timing),
      width: withTiming(values.targetWidth, timing),
      height: withTiming(values.targetHeight, timing),
    },
  };
};
