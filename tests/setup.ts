import { beforeEach } from 'vitest';
import { resetConfig } from '../src/config/index.js';

// Reset cached config between tests so env changes take effect
beforeEach(() => {
  resetConfig();
});
