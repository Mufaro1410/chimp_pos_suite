import { registerRootComponent } from 'expo';
import { installCrypto } from './src/platform';

// before anything makes an idempotency key
installCrypto();

// eslint-disable-next-line @typescript-eslint/no-require-imports
const App = require('./App').default;
registerRootComponent(App);
