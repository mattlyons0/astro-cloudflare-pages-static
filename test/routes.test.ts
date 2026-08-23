import { describe, expect, it } from 'vitest';
import type { AstroConfig, IntegrationResolvedRoute } from 'astro';
import {
  basePrefix,
  buildRoutesJson,
  dropCoveredIncludes,
  familyInclude,
  paramsFor,
  patternSource,
  shellPath,
  staticPageExcludes,
} from '../src/integration/routes.js';

function route(
  patternSegments: (string | string[])[],
): IntegrationResolvedRoute {
  // Astro segments are RoutePart[][] with bare content values: '[...slug]'
  // becomes content '...slug', '[id]' becomes 'id'. A nested array models a
  // single segment with mixed static and dynamic parts ('blog-[slug]').
  return {
    segments: patternSegments.map((segment) => {
      const parts = Array.isArray(segment) ? segment : [segment];
      return parts.map((part) => ({
        content: part.replace(/^\[|\]$/g, ''),
        dynamic: part.startsWith('['),
        spread: part.startsWith('[...'),
      }));
    }),
  } as IntegrationResolvedRoute;
}

function config(overrides: Partial<AstroConfig> = {}): AstroConfig {
  return {
    base: '/',
    trailingSlash: 'ignore',
    build: { format: 'directory' },
    ...overrides,
  } as AstroConfig;
}

describe('basePrefix', () => {
  it('is empty at root and strips trailing slashes', () => {
    expect(basePrefix(config())).toBe('');
    expect(basePrefix(config({ base: '/app/' }))).toBe('/app');
    expect(basePrefix(config({ base: '/app' }))).toBe('/app');
  });
});

describe('patternSource', () => {
  it('builds anchored patterns with capture groups', () => {
    expect(
      patternSource(route(['users', '[id]']), config()),
    ).toBe('^/users/([^/]+)/?$');
  });

  it('includes the base prefix', () => {
    expect(
      patternSource(route(['[token]']), config({ base: '/app' })),
    ).toBe('^/app/([^/]+)/?$');
  });

  it('matches rest params greedily', () => {
    expect(patternSource(route(['docs', '[...slug]']), config())).toBe(
      '^/docs/(.+)/?$',
    );
  });

  it('honors trailingSlash always/never', () => {
    expect(
      patternSource(route(['[id]']), config({ trailingSlash: 'always' })),
    ).toBe('^/([^/]+)/$');
    expect(
      patternSource(route(['[id]']), config({ trailingSlash: 'never' })),
    ).toBe('^/([^/]+)$');
  });

  it('escapes regex-special literals', () => {
    expect(patternSource(route(['v1.2', '[id]']), config())).toBe(
      '^/v1\\.2/([^/]+)/?$',
    );
  });

  it('handles mixed static/dynamic segments', () => {
    expect(patternSource(route([['blog-', '[slug]']]), config())).toBe(
      '^/blog-([^/]+)/?$',
    );
    expect(shellPath(route([['blog-', '[slug]']]), config())).toBe(
      '/blog-__ACPS_slug__/index.html',
    );
    expect(paramsFor(route([['blog-', '[slug]']]))).toEqual(['slug']);
  });
});

describe('paramsFor', () => {
  it('strips rest markers and keeps order', () => {
    expect(paramsFor(route(['[lang]', 'docs', '[...slug]']))).toEqual([
      'lang',
      'slug',
    ]);
  });
});

describe('shellPath', () => {
  it('uses /index.html for directory format', () => {
    expect(shellPath(route(['users', '[user_id]']), config())).toBe(
      '/users/__ACPS_user_id__/index.html',
    );
  });

  it('uses .html suffix for file format', () => {
    expect(
      shellPath(route(['docs', '[...slug]']), config({ build: { format: 'file' } as AstroConfig['build'] })),
    ).toBe('/docs/__ACPS_slug__.html');
  });
});

describe('familyInclude', () => {
  it('collapses at the first dynamic segment', () => {
    expect(
      familyInclude(
        route(['dashboard', 'community', '[identifier]', 'instance', '[instance]']),
        config(),
      ),
    ).toBe('/dashboard/community/*');
    expect(familyInclude(route(['accept-invitation', '[token]']), config())).toBe(
      '/accept-invitation/*',
    );
    expect(familyInclude(route(['[...slug]']), config())).toBe('/*');
  });

  it('keeps the base prefix', () => {
    expect(
      familyInclude(route(['shop', '[id]']), config({ base: '/app' })),
    ).toBe('/app/shop/*');
  });
});

describe('dropCoveredIncludes', () => {
  it('drops exact rules covered by wildcards but keeps siblings', () => {
    const result = dropCoveredIncludes([
      '/games/*',
      '/games/challenge',
      '/blog',
      '/blog/*',
    ]);
    expect(result.include.sort()).toEqual(['/blog/*', '/games/*']);
    expect(result.dropped.sort()).toEqual(['/blog', '/games/challenge']);
  });
});

describe('staticPageExcludes', () => {
  it('normalizes base-less trailing-slashed pathnames and applies the base', () => {
    const { excludes } = staticPageExcludes({
      pathnames: ['docs/intro/', 'docs/__ACPS_slug__/', '', 'blog/post/'],
      familyBases: ['/x/docs'],
      base: '/x',
      budget: 100,
    });
    expect(excludes).toEqual([
      '/x/docs/intro',
      '/x/docs/intro/index.html',
    ]);
  });

  it('caps output at the budget and reports truncation', () => {
    const { excludes, truncated } = staticPageExcludes({
      pathnames: ['docs/a/', 'docs/b/', 'docs/c/'],
      familyBases: ['/docs'],
      base: '',
      budget: 4,
    });
    expect(excludes).toEqual(['/docs/a', '/docs/a/index.html', '/docs/b', '/docs/b/index.html']);
    expect(truncated).toBe(1);
  });

  it('ignores pages outside every family', () => {
    const { excludes } = staticPageExcludes({
      pathnames: ['other/page/'],
      familyBases: ['/docs'],
      base: '',
      budget: 100,
    });
    expect(excludes).toEqual([]);
  });
});

describe('buildRoutesJson', () => {
  it('dedupes families and sorts output', () => {
    const json = buildRoutesJson({
      familyIncludes: ['/b/*', '/a/*', '/a/*'],
      shellPaths: ['/z/__ACPS_x__/index.html', '/a/__ACPS_y__/index.html'],
      excludePaths: ['/social-cards/*'],
      includePaths: [],
    });
    expect(json).toEqual({
      version: 1,
      include: ['/a/*', '/b/*'],
      exclude: [
        '/a/__ACPS_y__/index.html',
        '/social-cards/*',
        '/z/__ACPS_x__/index.html',
      ],
    });
  });

  it('returns null when there is nothing to route', () => {
    expect(
      buildRoutesJson({
        familyIncludes: [],
        shellPaths: [],
        excludePaths: [],
        includePaths: [],
      }),
    ).toBeNull();
  });

  it('still emits when only includePaths are present', () => {
    const json = buildRoutesJson({
      familyIncludes: [],
      shellPaths: [],
      excludePaths: [],
      includePaths: ['/_markdown-cache-variants/*'],
    });
    expect(json?.include).toEqual(['/_markdown-cache-variants/*']);
  });

  it('reports dropped rules through the callback', () => {
    const dropped: string[][] = [];
    buildRoutesJson({
      familyIncludes: ['/games/*', '/games/challenge'],
      shellPaths: [],
      excludePaths: [],
      includePaths: [],
      onDropped: (rules) => dropped.push(rules),
    });
    expect(dropped).toEqual([['/games/challenge']]);
  });

  it('throws past the Pages rule limit', () => {
    expect(() =>
      buildRoutesJson({
        familyIncludes: Array.from({ length: 60 }, (_, i) => `/f${i}/*`),
        shellPaths: Array.from({ length: 60 }, (_, i) => `/s${i}/x.html`),
        excludePaths: [],
        includePaths: [],
      }),
    ).toThrow(/at most 100/);
  });

  it('throws on over-long rules', () => {
    expect(() =>
      buildRoutesJson({
        familyIncludes: [`/${'x'.repeat(120)}/*`],
        shellPaths: [],
        excludePaths: [],
        includePaths: [],
      }),
    ).toThrow(/100 characters/);
  });
});
