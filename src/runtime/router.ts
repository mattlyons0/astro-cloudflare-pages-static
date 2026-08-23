/**
 * astro-cloudflare-pages-static runtime.
 *
 * This module is bundled verbatim into the deployed `_worker.js/router.js`.
 * It must stay dependency-free and environment-neutral (Cloudflare Workers
 * / Pages Functions), with no imports from `astro` or node builtins.
 *
 * Downstream integrations compose with it instead of rewriting generated
 * files: import `createRouter` (either from the copied `./router.js` or the
 * published `astro-cloudflare-pages-static/runtime` export) and wrap or
 * chain it behind custom logic. The generated `_worker.js/index.js` is a
 * thin entry that calls `createRouter(ROUTES)` with the build-time route
 * table; see `acps-manifest.json` for the machine-readable contract.
 */

/** A single dynamic route compiled at build time. */
export interface RuntimeRoute {
  /**
   * Anchored RegExp source matching request pathnames, base-path included.
   * Capture groups align 1:1 with {@link RuntimeRoute.params}.
   */
  pattern: string;
  /** Dist-root-relative path of the prebuilt HTML shell. */
  shellPath: string;
  /** Parameter names, in capture-group order. Rest params keep their name. */
  params: string[];
}

/** Minimal shape of the Pages ASSETS binding used by the router. */
export interface RuntimeEnv {
  ASSETS: {
    fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  };
}

/** Minimal shape of the Workers execution context used by the router. */
export interface RuntimeCtx {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

/** A composable Pages worker: a default-exportable object with `fetch`. */
export interface Router {
  fetch(request: Request, env: RuntimeEnv, ctx: RuntimeCtx): Promise<Response>;
}

const HTML_ESCAPE_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#039;',
};

/**
 * Escapes HTML-significant characters (`& < > " '`).
 *
 * Slashes are deliberately NOT escaped: they carry no XSS risk in text nodes
 * or double-quoted attribute values once the five characters above are
 * escaped, and escaping them corrupts URLs placed in `href`/`src` and breaks
 * parameter values interpolated into inline scripts.
 */
export function escapeHtml(unsafe: string): string {
  return unsafe.replace(/[&<>"']/g, (char) => HTML_ESCAPE_MAP[char]);
}

/** Matches placeholders emitted into shells, e.g. `__ACPS_user_id__`. */
export const PLACEHOLDER_REGEX = /__ACPS_(\w+)__/g;

/**
 * Replaces `__ACPS_<name>__` placeholders in shell HTML with param values.
 * Values are HTML-escaped. Unknown placeholders are left untouched so that
 * nested/unused markers never corrupt output.
 */
export function substituteParams(
  html: string,
  params: Record<string, string>,
): string {
  return html.replace(PLACEHOLDER_REGEX, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : escapeHtml(value);
  });
}

interface CompiledRoute extends RuntimeRoute {
  regex: RegExp;
}

const MAX_PATHNAME_LENGTH = 1024;

function decodeCapture(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    // Malformed percent-encoding in the URL: treat as no match.
    return null;
  }
}

/**
 * Creates a router for the given route table. Matching is first-match-wins
 * in table order; emit sorts routes most-specific-first.
 */
export function createRouter(routes: RuntimeRoute[]): Router {
  const compiled: CompiledRoute[] = routes.map((route) => ({
    ...route,
    regex: new RegExp(route.pattern),
  }));

  // Shells are static templates; one entry per route, bounded by route count.
  const shellCache = new Map<string, string>();

  async function fetchShell(
    shellPath: string,
    origin: string,
    env: RuntimeEnv,
  ): Promise<string | null> {
    const cached = shellCache.get(shellPath);
    if (cached !== undefined) return cached;

    const response = await env.ASSETS.fetch(
      new URL(shellPath, origin).toString(),
    );
    if (!response.ok) return null;

    const html = await response.text();
    shellCache.set(shellPath, html);
    return html;
  }

  return {
    async fetch(request, env): Promise<Response> {
      const url = new URL(request.url);
      const pathname = url.pathname;

      if (pathname.length > MAX_PATHNAME_LENGTH) {
        return new Response('URL Too Long', { status: 414 });
      }

      let matched: CompiledRoute | null = null;
      let params: Record<string, string> = {};

      for (const route of compiled) {
        const match = pathname.match(route.regex);
        if (!match) continue;

        const current: Record<string, string> = {};
        let ok = true;
        for (let i = 0; i < route.params.length; i++) {
          const decoded = decodeCapture(match[i + 1] ?? '');
          if (decoded === null) {
            ok = false;
            break;
          }
          current[route.params[i]] = decoded;
        }
        if (!ok) continue;

        matched = route;
        params = current;
        break;
      }

      // No dynamic route matched (or captures were malformed): fall through
      // to static asset serving untouched.
      if (!matched) {
        return env.ASSETS.fetch(request);
      }

      try {
        const html = await fetchShell(matched.shellPath, url.origin, env);

        // Shell missing from assets: serve the original request through the
        // platform instead of returning an error page body as HTML.
        if (html === null) {
          return env.ASSETS.fetch(request);
        }

        const headers = new Headers({
          'Content-Type': 'text/html; charset=utf-8',
          // Per-param pages are user-specific; never CDN-cache them.
          'Cache-Control': 'public, max-age=0, must-revalidate',
        });

        if (request.method === 'HEAD') {
          return new Response(null, { status: 200, headers });
        }

        return new Response(substituteParams(html, params), { headers });
      } catch (error) {
        console.error('[astro-cloudflare-pages-static] worker error:', error);
        return new Response('Internal Server Error', {
          status: 500,
          headers: { 'Content-Type': 'text/plain' },
        });
      }
    },
  };
}
