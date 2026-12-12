import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'app.siutracker.android',
  appName: 'SiuTracker',
  webDir: 'dist',
  // Plugin arguments include credentials and full backup contents, even in debug builds.
  loggingBehavior: 'none',
  server: {
    androidScheme: 'https',
    hostname: 'localhost',
  },
  android: {
    backgroundColor: '#F6F8F6',
  },
};

export default config;
