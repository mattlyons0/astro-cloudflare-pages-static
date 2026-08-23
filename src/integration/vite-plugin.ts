import path from 'path';
import { init, parse } from 'es-module-lexer';
import type { Plugin, ResolvedConfig, ViteDevServer } from 'vite';
import type { AstroIntegrationLogger } from 'astro';
import { INJECTION_MARKER, createPlaceholder } from '../constants.js';
import { substituteParams } from '../runtime/router.js';

/**
 * A route prepared at `astro:routes:resolved`, keyed by its entrypoint so
 * the Vite transform can find it without re-scanning the filesystem.
 */
export interface PreparedRoute {
  /** Astro route pattern, e.g. `/blog/[slug]`. */
  route: string;
  patternSource: string;
  /** Dist-relative shell asset path (ASSETS.fetch, manifest contract). */
  shellPath: string;
  /** Base-prefixed request path for the shell (excludes, dev URLs). */
  requestPath: string;
  familyInclude: string;
  params: string[];
  /**
   * Transform outcome:
   * - `'injected'`: page had no `getStaticPaths`; we injected one (client-dynamic).
   * - `'user'`: page exports its own `getStaticPaths` (built normally).
   * - absent: never seen by the transform.
   */
  status?: 'injected' | 'user';
}

/** State shared between the integration hooks and the Vite plugin. */
export interface PluginState {
  routes: Map<string, PreparedRoute>;
}

function normalizeId(id: string): string {
  return path.normalize(id).replace(/\\/g, '/');
}

export { normalizeId };

function hasExportedFunction(code: string, functionName: string): boolean {
  try {
    const [, exports] = parse(code);
    return exports.some((entry) => entry.n === functionName);
  } catch {
    return false;
  }
}

let lexReady: Promise<unknown> | undefined;
function ensureLexer(): Promise<unknown> {
  // es-module-lexer requires one-time init before parse(); idempotent.
  lexReady ??= init;
  return lexReady;
}

export function injectionSource(params: string[]): string {
  const placeholderParams = Object.fromEntries(
    params.map((param) => [param, createPlaceholder(param)]),
  );
  return `${INJECTION_MARKER}
export async function getStaticPaths() {
  return [{ params: ${JSON.stringify(placeholderParams)} }];
}`;
}

export type TransformDecision =
  | { action: 'ignore' }
  | { action: 'mark-injected' }
  | { action: 'mark-user' }
  | { action: 'inject'; code: string; map: null };

/**
 * Pure decision logic for the transform, unit-testable without Vite.
 * The marker check must come first: our own injected export would otherwise
 * be misread as a user-provided `getStaticPaths` on a second pass.
 */
export async function decideTransform(
  code: string,
  params: string[],
): Promise<TransformDecision> {
  if (code.includes(INJECTION_MARKER)) return { action: 'mark-injected' };
  await ensureLexer();
  if (hasExportedFunction(code, 'getStaticPaths')) {
    return { action: 'mark-user' };
  }
  if (params.length === 0) return { action: 'ignore' };
  return {
    action: 'inject',
    code: `${code}\n${injectionSource(params)}`,
    map: null,
  };
}

/** URL that serves a shell during dev (directory format serves the folder index). */
export function shellUrlPath(shellPath: string, format: string): string {
  if (format === 'file') return shellPath;
  return shellPath.replace(/\/index\.html$/, '');
}

interface DevRequestInfo {
  url: string;
  host: string;
  protocol: string;
}

async function handleDevRequest(
  reqInfo: DevRequestInfo,
  state: PluginState,
  format: string,
  logger: AstroIntegrationLogger | undefined,
  loadModule: (entrypoint: string) => Promise<void>,
): Promise<{ html: string } | null> {
  let pathname: string;
  try {
    pathname = new URL(reqInfo.url, 'http://localhost').pathname;
  } catch {
    return null;
  }

  const candidates = [...state.routes.entries()];
  // Same ordering contract as the worker: specific before wildcard.
  candidates.sort(([, a], [, b]) => {
    const segA = a.route.split('/').filter(Boolean).length;
    const segB = b.route.split('/').filter(Boolean).length;
    if (segA !== segB) return segB - segA;
    return (
      Number(a.patternSource.includes('(.+)')) -
      Number(b.patternSource.includes('(.+)'))
    );
  });

  for (const [entrypoint, candidate] of candidates) {
    // Cold start: the page module may not have been transformed yet. Load it
    // so injection runs before we decide how to serve this request.
    if (candidate.status === undefined) {
      await loadModule(entrypoint);
      candidate.status = state.routes.get(entrypoint)?.status;
    }
    if (candidate.status !== 'injected') continue;

    const regex = new RegExp(candidate.patternSource);
    const match = pathname.match(regex);
    if (!match) continue;

    const shellUrl = shellUrlPath(candidate.requestPath, format);
    if (pathname === shellUrl) return null;

    let decoded: Record<string, string> = {};
    try {
      decoded = Object.fromEntries(
        candidate.params.map((name, i) => [
          name,
          decodeURIComponent(match[i + 1] ?? ''),
        ]),
      );
    } catch {
      return null;
    }

    const shellFetchUrl = `${reqInfo.protocol}://${reqInfo.host}${encodeURI(shellUrl)}`;
    try {
      const response = await fetch(shellFetchUrl);
      if (!response.ok) {
        logger?.error(
          `failed to load shell ${shellUrl}: ${response.status}`,
        );
        return null;
      }
      const html = await response.text();
      return { html: substituteParams(html, decoded) };
    } catch (error) {
      logger?.error(
        `error fetching shell ${shellUrl}: ${error}`,
      );
      return null;
    }
  }

  return null;
}

export function createVitePlugin(
  state: PluginState,
  initialFormat: string,
  logger: AstroIntegrationLogger,
): Plugin {
  let config: ResolvedConfig | undefined;
  let format = initialFormat;

  return {
    name: 'astro-cloudflare-pages-static',
    enforce: 'post',

    // Page modules are compiled in server-side environments only; never
    // touch the client environment (its .astro stubs are throwaway stubs).
    applyToEnvironment(environment) {
      return environment.name !== 'client';
    },

    configResolved(resolvedConfig) {
      config = resolvedConfig;
    },

    transform: {
      filter: { id: /\.astro$|\.md$|\.mdx$|\.html$/ },
      handler: async (code, id) => {
        const prepared = state.routes.get(normalizeId(id));
        if (!prepared || !config) return;

        const decision = await decideTransform(code, prepared.params);

        switch (decision.action) {
          case 'mark-injected':
            prepared.status = 'injected';
            return;
          case 'mark-user':
            prepared.status = 'user';
            return;
          case 'inject':
            prepared.status = 'injected';
            logger.debug(`Injected getStaticPaths into ${id}`);
            return { code: decision.code, map: decision.map };
          default:
            return;
        }
      },
    },

    configureServer(server: ViteDevServer) {
      const loadModule = async (entrypoint: string) => {
        try {
          await server.ssrLoadModule(entrypoint);
        } catch (error) {
          logger.error(`failed to preload ${entrypoint}: ${error}`);
        }
      };

      const hintOnRouteChange = (file: string) => {
        if (
          /\/pages\/.*\[[^\]]+\]\.(astro|md|mdx)$/.test(normalizeId(file))
        ) {
          logger.info(
            `Dynamic route set changed (${file}); restart \`astro dev\` if new routes 404.`,
          );
        }
      };
      server.watcher.on('add', hintOnRouteChange);
      server.watcher.on('unlink', hintOnRouteChange);

      server.middlewares.use(async (req, res, next) => {
        const host = req.headers.host;
        if (!host || !req.url) return next();

        try {
          const result = await handleDevRequest(
            {
              url: req.url,
              host,
              protocol:
                (req.headers['x-forwarded-proto'] as string) ?? 'http',
            },
            state,
            format,
            logger,
            loadModule,
          );
          if (!result) return next();

          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.end(result.html);
        } catch (error) {
          logger.error(`dev error: ${error}`);
          res.statusCode = 500;
          res.end('Internal Server Error');
        }
      });
    },
  };
}
