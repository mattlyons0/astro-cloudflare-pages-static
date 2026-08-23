# astro-cloudflare-pages-static examples

Example project for [`astro-cloudflare-pages-static`](../README.md).

## Dev mode

```bash
npm install
npm run dev
```

Visit `http://localhost:4321`. Dynamic routes work in dev via the integration's middleware (params are substituted on request; no wrangler needed).

## Production preview

```bash
npm run build
npm run preview   # wrangler pages dev dist
```

Deploy with `wrangler pages deploy dist`.

## Example routes

| Route | Managed by |
| --- | --- |
| `/users/[id]` | Integration (no getStaticPaths; auto-injected + param rewrite) |
| `/docs/[...slug]` | Integration (rest param, same mechanism) |
| `/products/[category]/[id]` | Integration (multiple dynamic segments) |
| `/api/users.json` | User-managed endpoint |
| `/staticCollection/[...slug]` | User-managed content collection page (has getStaticPaths) |

## Build output

The build emits:

- `dist/_worker.js/` — Cloudflare Pages Function that rewrites `__ACPS_param__` placeholders to real params at request time
- `dist/_routes.json` — routes requests through the worker only where needed
- `dist/acps-manifest.json` — manifest of integration-managed dynamic pages

See [../README.md](../README.md) for full documentation.
