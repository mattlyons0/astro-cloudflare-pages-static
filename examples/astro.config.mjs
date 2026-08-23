import { defineConfig } from 'astro/config';
import cloudflarePagesStatic from 'astro-cloudflare-pages-static';

// https://astro.build/config
export default defineConfig({
  output: 'static',
  integrations: [
    // Dynamic routes without getStaticPaths are handled by the integration:
    // it injects one at build time and a Cloudflare Pages Function rewrites
    // params at request time.
    cloudflarePagesStatic(),
  ],
});
