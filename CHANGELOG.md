# Changelog

All notable changes to this project will be documented in this file.

## [2.0.0]

### Changed

- Rewritten as a native Astro integration: route discovery uses `astro:routes:resolved`, shells and matchers derive from Astro's own route data (base, `trailingSlash`, rest params, mixed static/dynamic segments), and artifacts are emitted from `astro:build:done` instead of Vite's `closeBundle`.
- `_routes.json` now includes only the dynamic route families (collapsed at the first placeholder segment) plus user `includePaths`, instead of `/*`. Static traffic no longer invokes the worker. Pages limits are validated at build time (100-rule cap, rule length, empty includes, splat/exact overlap).
- New machine-readable contract: `acps-manifest.json` with the full route table, include/exclude sets, and base path. Downstream integrations no longer need to parse `_routes.json` or sniff generated-file markers.
- Worker split into a stable composable module (`_worker.js/router.js`, also published as the `astro-cloudflare-pages-static/runtime` export) and a thin generated entry (`index.js`). Experimental upstream chaining was removed in favor of explicit wrapping.
- Single TypeScript runtime shared by dev middleware and worker, bundled dependency-free for the edge. Placeholder regex now supports underscored param names; shell fetch failures fall through to platform asset serving instead of returning an error body; HEAD requests are honored.
- HTML escaping reduced to `& < > " '` so parameter values stay usable in URLs.

### Fixed

- Trailing-slash variants of dynamic routes now match (patterns honor Astro's `trailingSlash` setting).
- Shell-not-found no longer serves the 404 body as HTML; it falls back to the original request.
- Dynamic routes under `base` path configurations now match correctly.
- Prerendered pages that share a URL family with a client-dynamic route are excluded from worker invocation, so the worker no longer shadows real static assets.
- Dev server serves parameterized routes reliably on cold start (page modules are preloaded before the middleware decides how to respond).
- Route entrypoints are matched path-normalized, fixing injection on Windows.

### Removed

- Support for Astro below v5; peer range is now `astro ^5 || ^6 || ^7`.
- The `glob` runtime dependency.

## [1.0.1] - 2025-11-23

### Fixed

- Fixed an issue with static content collections where they were incorrectly identified as dynamic routes.

## [1.0.0] - 2025-11-19

### Added

- Initial release of astro-cloudflare-pages-static.
- Automatic detection and handling of dynamic routes using `[param]` syntax.
- Automatic `getStaticPaths` injection for dynamic routes.
- Support for `Astro.params` in client-side dynamic routes.
- Worker chaining support for existing Cloudflare Workers.
- Development mode support without Wrangler.
