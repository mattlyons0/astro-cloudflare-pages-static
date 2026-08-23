import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GENERATED_FILE_MARKER,
  MANIFEST_FILENAME,
  MANIFEST_VERSION,
  PLACEHOLDER_REGEX,
  ROUTER_FILENAME,
  ROUTES_JSON_FILENAME,
  WORKER_DIR,
  WORKER_ENTRY_FILENAME,
} from '../constants.js';
import type {
  ClientDynamicRoute,
  PagesRoutesJson,
  PagesStaticManifest,
} from '../types.js';

/** Sorts routes so the worker's first-match-wins loop hits specific routes before wildcards. */
function bySpecificity(a: ClientDynamicRoute, b: ClientDynamicRoute): number {
  const segA = a.route.split('/').filter(Boolean).length;
  const segB = b.route.split('/').filter(Boolean).length;
  if (segA !== segB) return segB - segA;
  const spreadA = a.pattern.includes('(.+)') ? 1 : 0;
  const spreadB = b.pattern.includes('(.+)') ? 1 : 0;
  return spreadA - spreadB;
}

export function workerEntrySource(routes: ClientDynamicRoute[]): string {
  return `${GENERATED_FILE_MARKER}
// Do not edit: regenerate via \`astro build\`. To compose custom logic around
// dynamic-route rewriting, wrap this entry (import './${ROUTER_FILENAME}' or
// 'astro-cloudflare-pages-static/runtime') and see ${MANIFEST_FILENAME}.
import { createRouter } from './${ROUTER_FILENAME}';

const ROUTES = ${JSON.stringify(routes, null, 2)};

export default createRouter(ROUTES);
`;
}

/**
 * Verifies every expected shell exists in the build output and warns when a
 * shell does not contain any placeholder (a sign the page never renders its
 * params, which is legal but usually unintended).
 */
export async function verifyShells(
  distDir: string,
  routes: ClientDynamicRoute[],
): Promise<{ errors: string[]; warnings: string[] }> {
  const errors: string[] = [];
  const warnings: string[] = [];

  for (const route of routes) {
    const shellFile = path.join(distDir, route.shellPath.replace(/^\//, ''));
    let html: string;
    try {
      html = await fs.readFile(shellFile, 'utf8');
    } catch {
      errors.push(
        `Missing shell for ${route.route}: expected ${route.shellPath}. ` +
          'The page may have failed to prerender or uses an unsupported format.',
      );
      continue;
    }
    if (!PLACEHOLDER_REGEX.test(html)) {
      warnings.push(
        `Shell for ${route.route} (${route.shellPath}) contains no placeholders; ` +
          'the page likely never renders Astro.params, so the worker would serve it unchanged.',
      );
    }
    PLACEHOLDER_REGEX.lastIndex = 0;
  }

  return { errors, warnings };
}

export interface EmitInput {
  distDir: string;
  routes: ClientDynamicRoute[];
  routesJson: PagesRoutesJson | null;
  manifestBase: string;
  version: string;
}

/**
 * Writes `_worker.js/{index,router}.js`, `_routes.json`, and
 * `acps-manifest.json` into the deploy output.
 */
export async function emitWorkerArtifacts(input: EmitInput): Promise<void> {
  const { distDir } = input;
  const sorted = [...input.routes].sort(bySpecificity);
  const workerDir = path.join(distDir, WORKER_DIR);

  await fs.mkdir(workerDir, { recursive: true });

  // Resolution order:
  // 1. Bundled layout: this module lives at dist/index.js, router at
  //    dist/runtime/router.js.
  // 2. Source layout (vitest): src/integration/emit.ts -> repo dist/.
  const candidates = [
    fileURLToPath(new URL(`./runtime/${ROUTER_FILENAME}`, import.meta.url)),
    fileURLToPath(
      new URL(`../../dist/runtime/${ROUTER_FILENAME}`, import.meta.url),
    ),
  ];
  let routerSource: string | undefined;
  for (const candidate of candidates) {
    if (await fs.access(candidate).then(() => true, () => false)) {
      routerSource = candidate;
      break;
    }
  }
  if (!routerSource) {
    throw new Error(
      `[astro-cloudflare-pages-static] bundled runtime not found; reinstall the package or run its build step.`,
    );
  }
  await fs.copyFile(routerSource, path.join(workerDir, ROUTER_FILENAME));

  await fs.writeFile(
    path.join(workerDir, WORKER_ENTRY_FILENAME),
    workerEntrySource(sorted),
    'utf8',
  );

  if (input.routesJson) {
    await fs.writeFile(
      path.join(distDir, ROUTES_JSON_FILENAME),
      JSON.stringify(input.routesJson, null, 2) + '\n',
      'utf8',
    );
  }

  const manifest: PagesStaticManifest = {
    version: MANIFEST_VERSION,
    generatedBy: `astro-cloudflare-pages-static@${input.version}`,
    base: input.manifestBase,
    workerEntry: `${WORKER_DIR}/${WORKER_ENTRY_FILENAME}`,
    routerModule: `astro-cloudflare-pages-static/runtime`,
    include: input.routesJson?.include ?? [],
    exclude: input.routesJson?.exclude ?? [],
    routes: sorted,
  };
  await fs.writeFile(
    path.join(distDir, MANIFEST_FILENAME),
    JSON.stringify(manifest, null, 2) + '\n',
    'utf8',
  );
}
