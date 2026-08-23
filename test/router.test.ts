import { describe, expect, it } from 'vitest';
import {
  createRouter,
  escapeHtml,
  substituteParams,
  type RuntimeEnv,
} from '../src/runtime/router.js';

function envWith(shells: Record<string, string>): RuntimeEnv & {
  fallbacks: string[];
} {
  const fallbacks: string[] = [];
  return {
    fallbacks,
    ASSETS: {
      async fetch(input) {
        const url = input instanceof Request ? input.url : input.toString();
        fallbacks.push(url);
        const shell = shells[new URL(url).pathname];
        if (shell) return new Response(shell);
        return new Response('not found', { status: 404 });
      },
    },
  };
}

const ctx = { waitUntil() {}, passThroughOnException() {} };

function routerWith(...routes: Parameters<typeof createRouter>[0]) {
  return createRouter(routes);
}

describe('escapeHtml', () => {
  it('escapes the five HTML-significant characters only', () => {
    expect(escapeHtml(`<a href="x">&'`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;&amp;&#039;',
    );
    expect(escapeHtml('a/b\\c')).toBe('a/b\\c');
  });
});

describe('substituteParams', () => {
  it('replaces known placeholders with escaped values', () => {
    expect(
      substituteParams('<p>__ACPS_name__</p>', { name: '<b>' }),
    ).toBe('<p>&lt;b&gt;</p>');
  });

  it('leaves unknown placeholders untouched', () => {
    expect(substituteParams('__ACPS_a__ __ACPS_b__', { a: '1' })).toBe(
      '1 __ACPS_b__',
    );
  });

  it('supports underscores in param names', () => {
    expect(substituteParams('__ACPS_user_id__', { user_id: '7' })).toBe('7');
  });
});

describe('createRouter', () => {
  const route = {
    pattern: '^/users/([^/]+)/?$',
    shellPath: '/users/__ACPS_id__/index.html',
    params: ['id'],
  };

  it('rewrites the shell with decoded params', async () => {
    const env = envWith({
      '/users/__ACPS_id__/index.html': '<h1>__ACPS_id__</h1>',
    });
    const res = await routerWith(route).fetch(
      new Request('https://site.dev/users/caf%C3%A9'),
      env,
      ctx,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(await res.text()).toBe('<h1>café</h1>');
  });

  it('accepts trailing slashes per pattern', async () => {
    const env = envWith({
      '/users/__ACPS_id__/index.html': '__ACPS_id__',
    });
    const res = await routerWith(route).fetch(
      new Request('https://site.dev/users/9/'),
      env,
      ctx,
    );
    expect(await res.text()).toBe('9');
  });

  it('falls through to assets when nothing matches', async () => {
    const env = envWith({});
    const request = new Request('https://site.dev/static.css');
    const res = await routerWith(route).fetch(request, env, ctx);
    expect(env.fallbacks[0]).toContain('/static.css');
    expect(await res.text()).toBe('not found');
  });

  it('falls through to the original request when the shell is missing', async () => {
    const env = envWith({});
    const res = await routerWith(route).fetch(
      new Request('https://site.dev/users/1'),
      env,
      ctx,
    );
    // fallbacks[0] is the shell fetch; the retry must target the ORIGINAL url.
    expect(env.fallbacks[0]).toContain('/users/__ACPS_id__');
    expect(env.fallbacks[1]).toContain('/users/1');
    expect(res.status).toBe(404);
  });

  it('returns header-only responses for HEAD', async () => {
    const env = envWith({
      '/users/__ACPS_id__/index.html': '__ACPS_id__',
    });
    const res = await routerWith(route).fetch(
      new Request('https://site.dev/users/1', { method: 'HEAD' }),
      env,
      ctx,
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('');
  });

  it('skips routes whose captures are malformed percent-encodings', async () => {
    const env = envWith({
      '/users/__ACPS_id__/index.html': '__ACPS_id__',
    });
    const res = await routerWith(route).fetch(
      new Request('https://site.dev/users/%E0%A4%A'),
      env,
      ctx,
    );
    expect(res.status).toBe(404);
  });

  it('rejects overly long pathnames', async () => {
    const env = envWith({});
    const res = await routerWith(route).fetch(
      new Request(`https://site.dev/${'a'.repeat(2000)}`),
      env,
      ctx,
    );
    expect(res.status).toBe(414);
  });

  it('matches specific routes before wildcards (table order)', async () => {
    const env = envWith({
      '/docs/__ACPS_slug__/index.html': 'specific __ACPS_slug__',
    });
    const worker = routerWith(
      {
        pattern: '^/docs/(.+)/?$',
        shellPath: '/docs/__ACPS_slug__/index.html',
        params: ['slug'],
      },
      {
        pattern: '^/(.+)/?$',
        shellPath: '/catchall/index.html',
        params: ['rest'],
      },
    );
    const res = await worker.fetch(
      new Request('https://site.dev/docs/intro'),
      env,
      ctx,
    );
    expect(await res.text()).toBe('specific intro');
  });
});
