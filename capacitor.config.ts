import type { CapacitorConfig } from '@capacitor/cli';

const LIVE_SITE = 'https://nobodytrader.vercel.app';

const config: CapacitorConfig = {
  appId: 'com.mrnobody.trader',
  appName: 'MR NOBODY TRADER',
  webDir: 'mobile-web',
  backgroundColor: '#08090B',
  server: {
    url: LIVE_SITE,
    androidScheme: 'https',
    iosScheme: 'https',
    allowNavigation: ['nobodytrader.vercel.app', '*.vercel.app'],
  },
  plugins: {
    SplashScreen: {
      launchAutoHide: true,
      backgroundColor: '#08090B',
      showSpinner: false,
      androidScaleType: 'CENTER_CROP',
    },
    StatusBar: {
      style: 'DARK',
      backgroundColor: '#08090B',
    },
  },
  android: {
    allowMixedContent: false,
    backgroundColor: '#08090B',
  },
  ios: {
    backgroundColor: '#08090B',
    contentInset: 'automatic',
    preferredContentMode: 'mobile',
    scheme: 'MR NOBODY TRADER',
  },
};

export default config;
