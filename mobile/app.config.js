// app.json holds the settings; this adds the ChimpPOS look (icons, splash) and what depends on files that may not be there.
const { existsSync } = require('node:fs');
const { join } = require('node:path');

const BRAND_BLUE = '#1d6fdc';

module.exports = ({ config }) => {
  // Firebase's file for Android notifications (see the README: building the phone app)
  const google = join(__dirname, 'google-services.json');
  if (existsSync(google)) config.android = { ...config.android, googleServicesFile: './google-services.json' };

  // Brand: the chimp on ChimpPOS blue (the images in assets/ are made by brand/make.py)
  config.name = 'ChimpPOS'; // the name under the icon on the phone
  config.icon = './assets/icon.png';
  config.android = {
    ...config.android,
    adaptiveIcon: {
      ...(config.android?.adaptiveIcon ?? {}),
      backgroundColor: BRAND_BLUE,
      foregroundImage: './assets/android-icon-foreground.png',
      backgroundImage: './assets/android-icon-background.png',
      monochromeImage: './assets/android-icon-monochrome.png',
    },
  };
  config.web = { ...config.web, favicon: './assets/favicon.png', name: 'ChimpPOS' };
  const plugins = (config.plugins ?? []).filter((p) => (Array.isArray(p) ? p[0] : p) !== 'expo-splash-screen');
  // native splash: the same chimp the app's animated splash (src/components/Splash.tsx) starts from
  plugins.push(['expo-splash-screen', { image: './assets/splash-icon.png', imageWidth: 200, resizeMode: 'contain', backgroundColor: BRAND_BLUE }]);
  if (!plugins.some((p) => (Array.isArray(p) ? p[0] : p) === 'expo-sharing')) plugins.push('expo-sharing');
  config.plugins = plugins;
  return config;
};
