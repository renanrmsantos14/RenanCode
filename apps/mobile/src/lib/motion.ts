import {
  FadeIn,
  FadeInDown,
  FadeOut,
  LinearTransition,
  ReduceMotion,
} from "react-native-reanimated";

export const MOTION_ENTER = FadeIn.duration(160).reduceMotion(ReduceMotion.System);
export const MOTION_ENTER_UP = FadeInDown.duration(180).reduceMotion(ReduceMotion.System);
export const MOTION_EXIT = FadeOut.duration(120).reduceMotion(ReduceMotion.System);
export const MOTION_LAYOUT = LinearTransition.duration(180).reduceMotion(ReduceMotion.System);
