# astro-cloudflare-pages-static

An Astro integration for client-side dynamic routes on Cloudflare Pages.

Without this integration, static-output Astro dynamic routes only work if you itemize every path with `getStaticPaths()`, or you switch to server-side rendering. This integration offers a third option: keep `output: 'static'` and serve one pre-rendered HTML shell per dynamic route, rewritten at the edge by a minimal Pages Function.

The result behaves like SvelteKit's `adapter-static` fallback routing, but per-route: real `.astro` pages, full styling and prerendering, and parameterized URLs (`/users/42`, `/docs/a/b/c`) that never enumerate every value at build time.

## How it works

1. At build time, pages under `src/pages/**/[param].astro` that do **not** export `getStaticPaths` get one injected automatically, returning a placeholder param (e.g. `id: "__ACPS_id__"`). Astro renders a single shell page per route.
2. The integration emits `_worker.js/` into `dist/`: a thin entry plus a dependency-free router module. It also writes `_routes.json`, scoped so **only** the dynamic route families invoke the worker; everything else is served as free static assets.
3. At request time the worker matches the pathname against the route table, fetches the shell through the platform `ASSETS` binding, substitutes decoded parameters (HTML-escaped), and returns the response in about a millisecond.
4. A machine-readable `acps-manifest.json` describes everything that was emitted, for integrations that compose on top.

## Installation

Requires Astro 5 or newer (route discovery uses the `astro:routes:resolved` hook); tested against Astro 7.

```bash
npm install astro-cloudflare-pages-static
```

```js
// astro.config.mjs
import { defineConfig } from 'astro/config';
import cloudflarePagesStatic from 'astro-cloudflare-pages-static';

export default defineConfig({
  output: 'static',
  integrations: [cloudflarePagesStatic()],
});
```

Deploy `dist/` with `wrangler pages deploy dist`. Do not add `@astrojs/cloudflare`; that adapter targets Workers SSR and conflicts with this deployment model.

### Options

| Option | Type | Description |
| --- | --- | --- |
| `excludePaths` | `string[]` | Extra `_routes.json` exclude rules (e.g. `['/social-cards/*']`). Shells are always excluded automatically. |
| `includePaths` | `string[]` | Extra include rules merged into `_routes.json`, for outer workers that must run on additional routes. |

## Emitted artifacts

| Artifact | Purpose |
| --- | --- |
| `_worker.js/index.js` | Generated entry: calls `createRouter(ROUTES)` with the build-time route table. |
| `_worker.js/router.js` | The bundled runtime (see below). Stable import target. |
| `_routes.json` | Narrow include rules (one wildcard per dynamic route family) plus shell excludes. Validated against Pages limits: 100 rules max, non-empty includes, no overlapping splat/exact rules. |
| `acps-manifest.json` | Versioned contract: routes with patterns/shell paths/params, final include/exclude sets, base path. |

## Composing other workers

v2 is designed to be wrapped. Instead of editing generated files or chaining via `_worker.js` detection, register an integration **after** this one and rewrite the entry around the stable router module:

```ts
// your-integration.ts (runs in astro:build:done, after astro-cloudflare-pages-static)
import fs from 'node:fs/promises';
import type { AstroIntegration } from 'astro';

export function myNegotiation(): AstroIntegration {
  return {
    name: 'my-negotiation',
    hooks: {
      'astro:build:done': async ({ dir, logger }) => {
        const dist = new URL('.', dir);
        const entry = new URL('_worker.js/index.js', dist);

        // Read acps-manifest.json for route/include data instead of
        // reverse-engineering _routes.json. Its `routes` entries are
        // exactly the RuntimeRoute shape createRouter() consumes.
        const manifest = JSON.parse(
          await fs.readFile(new URL('acps-manifest.json', dist), 'utf8'),
        );

        await fs.writeFile(
          entry,
          `import { createRouter } from './router.js';
import { negotiate } from './negotiate.js';

const ROUTES = ${JSON.stringify(manifest.routes)};
const router = createRouter(ROUTES);

export default {
  async fetch(request, env, ctx) {
    if (await negotiate.canHandle(request)) return negotiate.serve(request, env);
    return router.fetch(request, env, ctx);
  },
};
`,
        );
        logger.info('my-negotiation installed');
      },
    },
  };
}
```

The generated `_worker.js/index.js` follows this same shape (`createRouter(ROUTES)` over the embedded table), so a wrapper simply regenerates it with its own logic around the call. Register wrapper integrations **after** this one so their `astro:build:done` runs later.

For TypeScript consumers, `import { createRouter } from 'astro-cloudflare-pages-static/runtime'` exposes the same module that ships inside `_worker.js/router.js`.

Use `includePaths` when your outer worker needs invocations beyond the dynamic families (e.g. content negotiation over static blog posts); the integration merges and validates them into `_routes.json`.

## Development

`astro dev` works without Wrangler. Requesting `/users/42` serves the dev-compiled shell with substituted parameters via a small middleware, mirroring production behavior.

Note: adding or removing dynamic route files mid-dev requires restarting the dev server for routing to pick them up.

## Migrating from 1.x

- Peer range is now `astro ^5 || ^6 || ^7`.
- Worker generation moved from Vite `closeBundle` to `astro:build:done`. Integrations that wrap this one should use `astro:build:done` and register after it.
- Experimental "chain an existing `_worker.js`" support was removed. Wrap the emitted entry as shown above instead; `GENERATED_FILE_MARKER` sniffing is no longer part of the contract.
- `_routes.json` now contains only the dynamic families (plus your `includePaths`), not `/*`. Sites typically see a large drop in billed function invocations.
- The generated route table serializes patterns under the key `pattern` (was internal). Downstream parsers should read `acps-manifest.json`.
- HTML escaping no longer escapes `/` or `\`; URLs placed in `href`/`src` stay intact.

## Limitations and security

- Substitution is plain text replacement of `__ACPS_<name>__` tokens. Parameter names must match `\w+`.
- Values are HTML-escaped (`& < > " '`). They are **not** safe for JavaScript contexts: avoid interpolating `Astro.params` values into inline scripts before substitution; read params client-side from the DOM or `location` instead.
- Dynamic endpoints (`src/pages/api/[x].ts`) are not managed; export your own `getStaticPaths` for those.
- Responses are sent with `Cache-Control: public, max-age=0, must-revalidate`; shells are per-parameter and must not be CDN-cached.
- A rest-param route only matches at least one segment; `/docs` itself needs its own page or redirect.

See `examples/` for a runnable Astro 7 project covering single params, multiple params, and rest params.

## License

MIT
