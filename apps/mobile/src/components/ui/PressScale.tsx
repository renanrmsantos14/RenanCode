import type { ReactNode } from "react";
import { Pressable, type PressableProps } from "react-native";
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { MOTION_DURATION, MOTION_EASE_OUT } from "../../lib/motion";

const PRESSED_SCALE = 0.97;
const PRESS_TIMING = { duration: MOTION_DURATION.exit, easing: MOTION_EASE_OUT };

/** A pressable that gives under the finger. `className` styles the scaled content. Not for glass. */
export function PressScale({
  children,
  className,
  ...pressable
}: Omit<PressableProps, "children" | "style" | "onPressIn" | "onPressOut"> & {
  readonly children: ReactNode;
  readonly className?: string;
}) {
  const reduceMotion = useReducedMotion();
  const scale = useSharedValue(1);
  const style = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  return (
    <Pressable
      {...pressable}
      onPressIn={() => {
        if (!reduceMotion) scale.set(withTiming(PRESSED_SCALE, PRESS_TIMING));
      }}
      onPressOut={() => scale.set(withTiming(1, PRESS_TIMING))}
    >
      <Animated.View className={className} style={style}>
        {children}
      </Animated.View>
    </Pressable>
  );
}
