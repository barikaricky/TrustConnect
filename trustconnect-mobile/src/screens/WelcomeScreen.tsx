import React from 'react';
import {
  Pressable,
  Platform,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { SafeAreaView } from 'react-native-safe-area-context';

const COLORS = {
  primary: '#2c3e67',
  primaryDark: '#1a2742',
  background: '#ffffff',
  surface: '#f5f7fa',
  text: '#1a1f2b',
  muted: '#687386',
  border: '#dde2ea',
};

const FONT_FAMILY = Platform.select({
  android: 'sans-serif-rounded',
  ios: 'Avenir Next',
  default: 'sans-serif',
});

interface WelcomeScreenProps {
  onHirePress: () => void;
  onRegisterPress: () => void;
  onCompanyPress: () => void;
  onLoginPress: () => void;
}

export default function WelcomeScreen({
  onHirePress,
  onRegisterPress,
  onCompanyPress,
  onLoginPress,
}: WelcomeScreenProps) {
  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="dark-content" backgroundColor={COLORS.background} />
      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.header}>
          <Text style={styles.logo}>TrustConnect</Text>
          <Text style={styles.tagline}>Find the right help. Get the job done.</Text>
        </View>

        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            onPress={onHirePress}
            style={styles.primaryButton}
          >
            <Text style={styles.primaryButtonText}>Find a professional</Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            onPress={onRegisterPress}
            style={styles.secondaryButton}
          >
            <Text style={styles.secondaryButtonText}>Join as a professional</Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            onPress={onCompanyPress}
            style={styles.textButton}
          >
            <MaterialCommunityIcons name="domain" size={16} color={COLORS.muted} />
            <Text style={styles.textButtonLabel}>Register your company</Text>
          </Pressable>
        </View>

        <View style={styles.footer}>
          <Text style={styles.footerPrompt}>Already have an account?</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Sign in to your account"
            onPress={onLoginPress}
            hitSlop={8}
          >
            <Text style={styles.footerLink}>Sign in</Text>
          </Pressable>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  content: {
    flexGrow: 1,
    width: '100%',
    maxWidth: 480,
    alignSelf: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 24,
    paddingTop: 48,
    paddingBottom: 24,
  },
  header: {
    alignItems: 'center',
    marginTop: 40,
  },
  logo: {
    color: COLORS.primaryDark,
    fontFamily: FONT_FAMILY,
    fontSize: 26,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  tagline: {
    marginTop: 8,
    color: COLORS.muted,
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    textAlign: 'center',
  },
  actions: {
    marginTop: 40,
  },
  primaryButton: {
    height: 52,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.primary,
  },
  primaryButtonText: {
    color: COLORS.background,
    fontFamily: FONT_FAMILY,
    fontSize: 16,
    fontWeight: '600',
  },
  secondaryButton: {
    height: 52,
    marginTop: 12,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.background,
  },
  secondaryButtonText: {
    color: COLORS.primary,
    fontFamily: FONT_FAMILY,
    fontSize: 16,
    fontWeight: '600',
  },
  textButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 44,
    marginTop: 4,
  },
  textButtonLabel: {
    color: COLORS.muted,
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '500',
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  footerPrompt: {
    color: COLORS.muted,
    fontFamily: FONT_FAMILY,
    fontSize: 14,
  },
  footerLink: {
    color: COLORS.primary,
    fontFamily: FONT_FAMILY,
    fontSize: 14,
    fontWeight: '600',
  },
});
