// The app shares business logic with the desktop app through ../packages/core (TypeScript source).
// Metro only looks inside the project by default, so tell it about that folder and where to find
// the packages core depends on (decimal.js is installed in this app and at the repo root).
const { getDefaultConfig } = require('expo/metro-config');
const path = require('path');

const projectRoot = __dirname;
const repoRoot = path.resolve(projectRoot, '..');

const config = getDefaultConfig(projectRoot);
config.watchFolders = [path.join(repoRoot, 'packages/core')];
config.resolver.nodeModulesPaths = [path.join(projectRoot, 'node_modules'), path.join(repoRoot, 'node_modules')];
// One copy of React: never let core (or anything) pick up the desktop app's React 18 from the root.
config.resolver.extraNodeModules = {
  react: path.join(projectRoot, 'node_modules/react'),
  'react-native': path.join(projectRoot, 'node_modules/react-native'),
};

module.exports = config;
