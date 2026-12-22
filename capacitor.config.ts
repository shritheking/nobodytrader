import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.mrnobody.trader',
  appName: 'MR NOBODY TRADER',
  webDir: 'dist',
  backgroundColor: '#08090B',
  server: {
    androidScheme: 'https',
    iosScheme: 'https',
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
