import { rm } from 'node:fs/promises';
import { build } from 'esbuild';

await rm('dist', { recursive: true, force: true });

const shared = {
  bundle: true,
  format: 'esm',
  target: 'es2022',
  sourcemap: false,
  legalComments: 'none',
  logLevel: 'info',
};

// Integration entry: bundled for node (astro/vite stay external).
await build({
  ...shared,
  entryPoints: ['src/index.ts'],
  outfile: 'dist/index.js',
  platform: 'node',
  external: ['astro', 'vite'],
});

// Worker runtime: self-contained ESM, no imports at all.
await build({
  ...shared,
  entryPoints: ['src/runtime/router.ts'],
  outfile: 'dist/runtime/router.js',
  platform: 'browser',
});
