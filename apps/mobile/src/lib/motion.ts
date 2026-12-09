import {
  Easing,
  type EntryExitAnimationFunction,
  FadeIn,
  FadeInDown,
  FadeOut,
  LinearTransition,
  ReduceMotion,
  withTiming,
} from "react-native-reanimated";

export const MOTION_ENTER = FadeIn.duration(160).reduceMotion(ReduceMotion.System);
export const MOTION_ENTER_UP = FadeInDown.duration(180).reduceMotion(ReduceMotion.System);
export const MOTION_EXIT = FadeOut.duration(120).reduceMotion(ReduceMotion.System);
export const MOTION_LAYOUT = LinearTransition.duration(180).reduceMotion(ReduceMotion.System);


/** New message rows: rise 8px and scale .97 to rest, with a slight overshoot. */
export const MOTION_MESSAGE_ENTER: EntryExitAnimationFunction = () => {
  "worklet";
  const timing = {
    duration: 280,
    easing: Easing.bezier(0.2, 0.9, 0.3, 1.15),
    reduceMotion: ReduceMotion.System,
  };
  return {
    initialValues: { opacity: 0, transform: [{ translateY: 8 }, { scale: 0.97 }] },
    animations: {
      opacity: withTiming(1, { ...timing, easing: Easing.out(Easing.quad) }),
      transform: [{ translateY: withTiming(0, timing) }, { scale: withTiming(1, timing) }],
    },
  };
};
