import { preview } from 'astro';

// Keep the test server independent of any interactive Astro CLI preview.
await preview({ server: { host: '127.0.0.1', port: 4336 } });
