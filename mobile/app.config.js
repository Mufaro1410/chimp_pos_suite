// app.json holds the settings; this adds what depends on files that may not be there.
const { existsSync } = require('node:fs');
const { join } = require('node:path');

module.exports = ({ config }) => {
  // Firebase's file for Android notifications (see the README: building the phone app)
  const google = join(__dirname, 'google-services.json');
  if (existsSync(google)) config.android = { ...config.android, googleServicesFile: './google-services.json' };
  return config;
};
