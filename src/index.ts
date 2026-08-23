import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AstroConfig,
  AstroIntegration,
  AstroIntegrationLogger,
  IntegrationResolvedRoute,
} from 'astro';
import packageJson from '../package.json';
import {
  MANIFEST_FILENAME,
  PAGES_RULES_LIMIT,
  ROUTES_JSON_FILENAME,
  WORKER_DIR,
} from './constants.js';
import {
  RoutesJsonError,
  basePrefix,
  buildRoutesJson,
  familyInclude,
  paramsFor,
  patternSource,
  shellPath,
  shellRequestPath,
  staticPageExcludes,
} from './integration/routes.js';
import {
  createVitePlugin,
  normalizeId,
  type PluginState,
  type PreparedRoute,
} from './integration/vite-plugin.js';
import { emitWorkerArtifacts, verifyShells } from './integration/emit.js';
import type {
  ClientDynamicRoute,
  CloudflarePagesStaticOptions,
} from './types.js';

export type {
  ClientDynamicRoute,
  CloudflarePagesStaticOptions,
  PagesRoutesJson,
  PagesStaticManifest,
} from './types.js';
export { RoutesJsonError } from './integration/routes.js';

function assertStringArray(
  value: unknown,
  name: string,
): asserts value is string[] | undefined {
  if (value === undefined) return;
  if (
    !Array.isArray(value) ||
    !value.every((entry) => typeof entry === 'string')
  ) {
    throw new Error(`[astro-cloudflare-pages-static] ${name} must be an array of strings`);
  }
}

function isDynamic(route: IntegrationResolvedRoute): boolean {
  return route.segments.some((segmentParts) =>
    segmentParts.some((part) => part.dynamic),
  );
}

function prepareRoutes(
  routes: IntegrationResolvedRoute[],
  config: AstroConfig,
): Map<string, PreparedRoute> {
  const rootDir = fileURLToPath(config.root);
  const prepared = new Map<string, PreparedRoute>();
  for (const route of routes) {
    if (route.type !== 'page') continue;
    if (!isDynamic(route)) continue;
    if (route.isPrerendered === false) continue;

    // Astro 7 RouteData.component is relative to the project root; accept
    // plain paths and file:// URLs and normalize everything to absolute.
    let entrypoint: string;
    try {
      const raw = route.entrypoint.startsWith('file://')
        ? fileURLToPath(route.entrypoint)
        : route.entrypoint;
      entrypoint = normalizeId(
        path.isAbsolute(raw) ? raw : path.resolve(rootDir, raw),
      );
    } catch {
      // Virtual or non-file entrypoints cannot be transformed; skip.
      continue;
    }
    if (prepared.has(entrypoint)) continue;

    prepared.set(entrypoint, {
      route: route.pattern,
      patternSource: patternSource(route, config),
      // Dist-relative asset path (ASSETS.fetch / manifest contract).
      shellPath: shellPath(route, config),
      // Base-prefixed request path (_routes.json excludes, dev URLs).
      requestPath: shellRequestPath(route, config),
      familyInclude: familyInclude(route, config),
      params: paramsFor(route),
    });
  }
  return prepared;
}

export default function cloudflarePagesStatic(
  options: CloudflarePagesStaticOptions = {},
): AstroIntegration {
  assertStringArray(options.excludePaths, 'excludePaths');
  assertStringArray(options.includePaths, 'includePaths');

  const excludePaths = options.excludePaths ?? [];
  const includePaths = options.includePaths ?? [];

  let astroConfig: AstroConfig | undefined;
  // Refreshed at astro:config:done so later integrations can still mutate
  // base/trailingSlash/format; routes:resolved needs the early snapshot.
  let finalConfig: AstroConfig | undefined;
  const state: PluginState = { routes: new Map() };

  return {
    name: 'astro-cloudflare-pages-static',
    hooks: {
      'astro:config:setup': ({ config, updateConfig, logger }) => {
        if (config.output === 'server') {
          logger.warn(
            'output is "server"; dynamic pages already work without this integration.',
          );
        }

        astroConfig = config;
        state.routes = new Map();

        updateConfig({
          vite: {
            plugins: [createVitePlugin(state, config.build.format, logger)],
          },
        });
      },

      'astro:config:done': ({ config }) => {
        finalConfig = config;
      },

      'astro:routes:resolved': ({ routes }) => {
        if (!astroConfig) return;
        state.routes = prepareRoutes(routes, astroConfig);
      },

      'astro:build:done': async ({ dir, pages, logger }) => {
        const distDir = fileURLToPath(dir);
        const config = finalConfig ?? astroConfig;
        if (!config) return;

        const all = [...state.routes.values()];
        const injected = all.filter((route) => route.status === 'injected');
        const unseen = all.filter((route) => route.status === undefined);

        if (unseen.length > 0) {
          logger.warn(
            `${unseen.length} dynamic page(s) were never transformed and are excluded: ` +
              unseen.map((route) => route.route).join(', '),
          );
        }

        if (injected.length === 0 && includePaths.length === 0) {
          logger.info(
            'no client-dynamic routes detected; skipping worker emission.',
          );
          return;
        }

        // A root-level dynamic route collapses to include '/*': every request
        // invokes the worker (the v1 billing footgun). Warn loudly.
        const rootFamily = `${basePrefix(config)}/*`;
        if (injected.some((route) => route.familyInclude === rootFamily)) {
          logger.warn(
            'a root-level dynamic route makes _routes.json include \'/*\'; every request to the site will invoke the worker.',
          );
        }

        const clientDynamicRoutes: ClientDynamicRoute[] = injected.map(
          (route) => ({
            route: route.route,
            pattern: route.patternSource,
            shellPath: route.shellPath,
            params: route.params,
          }),
        );

        const { errors, warnings } = await verifyShells(
          distDir,
          clientDynamicRoutes,
        );
        for (const warning of warnings) {
          logger.warn(warning);
        }
        if (errors.length > 0) {
          throw new Error(
            `[astro-cloudflare-pages-static] shell verification failed:\n${errors.join('\n')}`,
          );
        }

        // Prerendered pages under a dynamic family must be excluded so the
        // worker never shadows real static assets (e.g. docs/intro.md next to
        // docs/[...slug]). Budget-capped against the Pages rule limit.
        const familyBases = [
          ...new Set(
            injected.map((route) => route.familyInclude.replace(/\/\*$/, '')),
          ),
        ].filter((base) => base !== '' && base !== '/');
        const knownExcludes =
          new Set(injected.map((route) => route.requestPath)).size +
          excludePaths.length +
          includePaths.length +
          new Set(injected.map((route) => route.familyInclude)).size;
        const { excludes: pageExcludes, truncated } = staticPageExcludes({
          pathnames: pages.map((page) => page.pathname),
          familyBases,
          base: basePrefix(config),
          budget: Math.max(0, PAGES_RULES_LIMIT - knownExcludes),
        });
        if (truncated > 0) {
          logger.warn(
            `${truncated} prerendered page(s) under dynamic families could not be excluded (rule limit); they will be served by the worker instead of as static assets.`,
          );
        }

        let routesJson = null;
        try {
          routesJson = buildRoutesJson({
            familyIncludes: injected.map((route) => route.familyInclude),
            // Excludes operate on request paths: base-prefixed.
            shellPaths: injected.map((route) => route.requestPath),
            excludePaths: [...excludePaths, ...pageExcludes],
            includePaths,
            onDropped: (dropped) => {
              logger.warn(
                `dropping include rules covered by wildcards: ${dropped.join(', ')}`,
              );
            },
          });
        } catch (error) {
          if (error instanceof RoutesJsonError) {
            throw new Error(`[astro-cloudflare-pages-static] ${error.message}`);
          }
          throw error;
        }

        await emitWorkerArtifacts({
          distDir,
          routes: clientDynamicRoutes,
          routesJson,
          manifestBase: config.base === '/' ? '' : config.base,
          version: packageJson.version,
        });

        logger.info(
          `emitted ${WORKER_DIR}/ (${clientDynamicRoutes.length} route(s)), ` +
            `${ROUTES_JSON_FILENAME}, ${MANIFEST_FILENAME}.`,
        );
      },
    },
  };
}
