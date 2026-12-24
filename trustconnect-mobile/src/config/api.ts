import { Platform } from 'react-native';

/**
 * API Configuration - Auto-detect backend URL.
 * EXPO_PUBLIC_API_URL can override the backend host when needed.
 */

// Try to load the IP from the file the backend writes on startup
let BACKEND_URL: string | null = null;
try {
  const config = require('../../tunnel-url.json');
  BACKEND_URL = config?.url || null;
} catch {
  // File doesn't exist yet
}

/**
 * Get the API base URL - works on physical devices, emulators, and web
 */
const toApiBaseUrl = (url: string): string =>
  `${url.replace(/\/+$/, '').replace(/\/api$/, '')}/api`;

const getApiUrl = (): string => {
  const configuredUrl = process.env.EXPO_PUBLIC_API_URL?.trim();
  const isLocalWeb =
    Platform.OS === 'web' &&
    typeof window !== 'undefined' &&
    (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
  const isAndroidEmulatorUrl = configuredUrl
    ? /^https?:\/\/10\.0\.2\.2(?::|\/|$)/.test(configuredUrl)
    : false;

  if (configuredUrl && !(isLocalWeb && isAndroidEmulatorUrl)) {
    const url = toApiBaseUrl(configuredUrl);
    console.log('🌍 Using configured backend URL:', url);
    return url;
  }

  // In the local browser, a stale LAN address should not override localhost.
  if (isLocalWeb) {
    return 'http://localhost:3000/api';
  }

  if (BACKEND_URL) {
    const url = toApiBaseUrl(BACKEND_URL);
    console.log('🌍 Using backend URL from config:', url);
    return url;
  }
  
  // Fallback for web/localhost
  if (Platform.OS === 'web') {
    return 'http://localhost:3000/api';
  }
  
  // Fallback for mobile - use common local network IP
  // This updates automatically when backend restarts
  console.log('⚠️ No tunnel-url.json found. Start backend first, then restart Expo.');
  return 'http://localhost:3000/api';
};

export let API_BASE_URL = getApiUrl();

/**
 * Update API URL at runtime
 */
export const updateApiUrl = (newBaseUrl: string) => {
  API_BASE_URL = toApiBaseUrl(newBaseUrl);
  console.log('🔄 API URL updated to:', API_BASE_URL);
};

export const API_ENDPOINTS = {
  AUTH: {
    REGISTER: '/auth/register',
    LOGIN: '/auth/login',
    VERIFY_OTP: '/auth/verify-otp',
    ME: '/auth/me',
  },
};
