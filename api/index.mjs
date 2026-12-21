import { createRailPulseApp } from '../server/app.mjs';

const app = createRailPulseApp({ wsSupported: false });

export default app;
