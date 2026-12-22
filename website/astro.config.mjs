import { defineConfig } from 'astro/config';

export default defineConfig({
  site: process.env.SITE_ORIGIN,
  base: process.env.SITE_BASE_PATH || '/',
  devToolbar: { enabled: false },
  trailingSlash: 'always',
});
