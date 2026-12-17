import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedProps,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";
import { MARK_D, MARK_LEN, MARK_W } from "@/lib/brand-mark";
import { colors, fonts } from "@/lib/theme";

// Loading screen: the G&D letters are traced in copper, filled in, then traced
// again - the same loader as the iPhone app. Reanimated, UI-thread.

const AnimatedPath = Animated.createAnimatedComponent(Path);
const MARK_H = 64;
const TRACE_MS = 1600;
const FILL_MS = 450;
const HOLD_MS = 1100;
const RESET_MS = 350;

export function Splash({ subtitle }: { subtitle?: string }) {
  const reduceMotion = useReducedMotion();
  const trace = useSharedValue(reduceMotion ? 1 : 0);
  const fill = useSharedValue(reduceMotion ? 1 : 0);
  const breathe = useSharedValue(0);

  useEffect(() => {
    if (reduceMotion) return;
    trace.value = withRepeat(
      withSequence(
        withTiming(1, { duration: TRACE_MS, easing: Easing.inOut(Easing.ease) }),
        withDelay(FILL_MS + HOLD_MS, withTiming(0, { duration: RESET_MS })),
      ),
      -1,
      false,
    );
    fill.value = withRepeat(
      withSequence(
        withDelay(TRACE_MS, withTiming(1, { duration: FILL_MS, easing: Easing.in(Easing.ease) })),
        withDelay(HOLD_MS, withTiming(0, { duration: RESET_MS })),
      ),
      -1,
      false,
    );
    breathe.value = withRepeat(
      withTiming(1, { duration: 2000, easing: Easing.inOut(Easing.sin) }),
      -1,
      true,
    );
    return () => {
      cancelAnimation(trace);
      cancelAnimation(fill);
      cancelAnimation(breathe);
    };
  }, [reduceMotion, trace, fill, breathe]);

  const strokeProps = useAnimatedProps(() => ({
    strokeDashoffset: MARK_LEN * (1 - trace.value),
  }));
  const fillProps = useAnimatedProps(() => ({ fillOpacity: fill.value }));
  const subtitleStyle = useAnimatedStyle(() => ({ opacity: 0.45 + breathe.value * 0.45 }));

  const width = (MARK_H * MARK_W) / 100;
  return (
    <View
      style={styles.root}
      accessibilityRole="progressbar"
      accessibilityLabel={subtitle ?? "Loading"}
    >
      <View style={styles.glow} />
      <Svg width={width + 6} height={MARK_H + 6} viewBox={`-3 -3 ${MARK_W + 6} 106`}>
        <AnimatedPath d={MARK_D} fill={colors.text} animatedProps={fillProps} />
        <AnimatedPath
          d={MARK_D}
          fill="none"
          stroke={colors.accent}
          strokeWidth={2.4}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray={[MARK_LEN, MARK_LEN]}
          animatedProps={strokeProps}
        />
      </Svg>

      {subtitle ? (
        <Animated.Text style={[styles.subtitle, subtitleStyle]}>{subtitle}</Animated.Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.bg,
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  glow: {
    position: "absolute",
    width: 320,
    height: 320,
    borderRadius: 160,
    backgroundColor: colors.accent,
    opacity: 0.07,
  },
  subtitle: {
    marginTop: 28,
    color: colors.mutedDim,
    fontFamily: fonts.mono,
    fontSize: 11,
    letterSpacing: 1.5,
    textTransform: "uppercase",
    textAlign: "center",
  },
});
