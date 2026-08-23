import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { emitWorkerArtifacts, verifyShells, workerEntrySource } from '../src/integration/emit.js';
import { MANIFEST_FILENAME, ROUTES_JSON_FILENAME, WORKER_DIR } from '../src/constants.js';
import type { ClientDynamicRoute } from '../src/types.js';

const routeA: ClientDynamicRoute = {
  route: '/accept-invitation/[token]',
  pattern: '^/accept-invitation/([^/]+)/?$',
  shellPath: '/accept-invitation/__ACPS_token__/index.html',
  params: ['token'],
};

describe('workerEntrySource', () => {
  it('embeds the route table and imports the local router', () => {
    const source = workerEntrySource([routeA]);
    expect(source).toContain("from './router.js'");
    expect(source).toContain('"pattern": "^/accept-invitation/([^/]+)/?$"');
    // Regression: the generated table must use the runtime contract key.
    // A mismatch yields new RegExp(undefined): an always-match empty regex.
    expect(source).not.toContain('"patternSource"');
    const table = JSON.parse(
      source.slice(source.indexOf('['), source.lastIndexOf(']') + 1),
    );
    expect(table[0].pattern).toBe('^/accept-invitation/([^/]+)/?$');
    expect(source).toContain('export default createRouter(ROUTES);');
  });
});

describe('verifyShells', () => {
  it('errors on missing shells and warns on placeholder-free shells', async () => {
    const distDir = await mkdtemp(path.join(tmpdir(), 'acps-'));
    const present = path.join(
      distDir,
      routeA.shellPath.replace(/^\//, ''),
    );
    await mkdir(path.dirname(present), { recursive: true });
    await writeFile(present, '<p>no placeholder here</p>', 'utf8');

    const missing: ClientDynamicRoute = {
      ...routeA,
      route: '/docs/[...slug]',
      shellPath: '/docs/__ACPS_slug__/index.html',
    };

    const { errors, warnings } = await verifyShells(distDir, [
      routeA,
      missing,
    ]);
    expect(warnings[0]).toContain('contains no placeholders');
    expect(errors[0]).toContain('/docs/[...slug]');
  });
});

describe('emitWorkerArtifacts', () => {
  it('writes entry, router copy, routes json and manifest', async () => {
    const distDir = await mkdtemp(path.join(tmpdir(), 'acps-emit-'));
    await emitWorkerArtifacts({
      distDir,
      routes: [routeA],
      routesJson: {
        version: 1,
        include: ['/accept-invitation/*'],
        exclude: [routeA.shellPath],
      },
      manifestBase: '',
      version: '2.0.0',
    });

    const entry = await readFile(
      path.join(distDir, WORKER_DIR, 'index.js'),
      'utf8',
    );
    expect(entry).toContain('createRouter');

    // The copied router must be the real bundled runtime (self-contained).
    const router = await readFile(
      path.join(distDir, WORKER_DIR, 'router.js'),
      'utf8',
    );
    expect(router).toContain('createRouter');
    expect(router).not.toContain('import ');

    const routesJson = JSON.parse(
      await readFile(path.join(distDir, ROUTES_JSON_FILENAME), 'utf8'),
    );
    expect(routesJson.include).toEqual(['/accept-invitation/*']);

    const manifest = JSON.parse(
      await readFile(path.join(distDir, MANIFEST_FILENAME), 'utf8'),
    );
    expect(manifest.version).toBe(1);
    expect(manifest.routes[0].route).toBe('/accept-invitation/[token]');
    expect(manifest.workerEntry).toBe('_worker.js/index.js');
  });

  it('generated entry drives the copied router end-to-end', async () => {
    // Regression: the serialized table keys must match what createRouter()
    // reads. A mismatch yields new RegExp(undefined), an always-match empty
    // regex that serves the first route's shell for every request.
    const distDir = await mkdtemp(path.join(tmpdir(), 'acps-e2e-'));
    await emitWorkerArtifacts({
      distDir,
      routes: [routeA],
      routesJson: null,
      manifestBase: '',
      version: '2.0.0',
    });

    const worker = await import(
      path.join(distDir, WORKER_DIR, 'index.js')
    );
    const shells = new Map([
      [routeA.shellPath, '<h1>__ACPS_token__</h1>'],
    ]);
    const env = {
      ASSETS: {
        async fetch(input: RequestInfo | URL) {
          const url = input instanceof Request ? input.url : String(input);
          const shell = shells.get(new URL(url).pathname);
          return shell
            ? new Response(shell)
            : new Response('nf', { status: 404 });
        },
      },
    };
    const ctx = { waitUntil() {}, passThroughOnException() {} };

    const res = await worker.default.fetch(
      new Request('https://site.dev/accept-invitation/tok-9'),
      env,
      ctx,
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('<h1>tok-9</h1>');
  });
});
