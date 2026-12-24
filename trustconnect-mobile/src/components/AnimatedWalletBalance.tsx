import React, { useEffect, useRef } from 'react';
import { StyleProp, TextStyle } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
} from 'react-native-reanimated';

interface AnimatedWalletBalanceProps {
  amount: number;
  style: StyleProp<TextStyle>;
}

export default function AnimatedWalletBalance({ amount, style }: AnimatedWalletBalanceProps) {
  const scale = useSharedValue(1);
  const previousAmount = useRef(amount);

  useEffect(() => {
    if (previousAmount.current !== amount) {
      scale.value = withSequence(
        withSpring(1.06, { damping: 10, stiffness: 220 }),
        withSpring(1, { damping: 12, stiffness: 180 })
      );
      previousAmount.current = amount;
    }
  }, [amount, scale]);

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: scale.value }],
  }));

  return (
    <Animated.Text style={[style, animatedStyle]}>
      ₦{amount.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
    </Animated.Text>
  );
}
