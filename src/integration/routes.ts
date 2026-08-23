import type { AstroConfig, IntegrationResolvedRoute } from 'astro';
import {
  PAGES_RULES_LIMIT,
  PAGES_RULE_MAX_LENGTH,
  createPlaceholder,
} from '../constants.js';
import type { PagesRoutesJson } from '../types.js';

/** Normalized base prefix: '' for root, otherwise no trailing slash ('/app'). */
export function basePrefix(config: AstroConfig): string {
  if (!config.base || config.base === '/') return '';
  return '/' + config.base.replace(/^\/+|\/+$/g, '');
}

function escapeLiteral(segment: string): string {
  return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function trailingSlashSuffix(config: AstroConfig): string {
  switch (config.trailingSlash) {
    case 'always':
      return '/';
    case 'never':
      return '';
    default:
      // 'ignore': accept both forms.
      return '/?';
  }
}

/**
 * Builds the anchored RegExp source for a route, matching request pathnames
 * with the site base included. Capture groups align with `paramsFor(route)`.
 *
 * Segments may mix static and dynamic parts (`blog-[slug]`); each dynamic
 * part contributes one capture group in segment order.
 */
export function patternSource(
  route: IntegrationResolvedRoute,
  config: AstroConfig,
): string {
  const prefix = basePrefix(config);
  const parts = route.segments.map((segmentParts) =>
    segmentParts
      .map((part) =>
        part.dynamic
          ? part.spread
            ? '(.+)'
            : '([^/]+)'
          : escapeLiteral(part.content),
      )
      .join(''),
  );
  const body = `/${parts.join('/')}`;
  return `^${prefix}${body}${trailingSlashSuffix(config)}$`;
}

/** Parameter names in capture-group order; rest params keep their bare name. */
export function paramsFor(route: IntegrationResolvedRoute): string[] {
  const params: string[] = [];
  for (const segmentParts of route.segments) {
    const dynamic = segmentParts.find((part) => part.dynamic);
    if (dynamic) params.push(dynamic.content.replace(/^\.\.\./, ''));
  }
  return params;
}

/**
 * Dist-root-relative shell asset path for a route. Rest params collapse to a
 * single placeholder segment; the file suffix follows `build.format`.
 * Mixed segments keep their static parts verbatim (`blog-[slug]` ->
 * `blog-__ACPS_slug__`).
 *
 * Deliberately NOT base-prefixed: Astro writes pages to the output root
 * regardless of `config.base`; the base exists only in URL space. Use
 * `shellRequestPath()` for request-space forms (_routes.json excludes).
 */
export function shellPath(
  route: IntegrationResolvedRoute,
  config: AstroConfig,
): string {
  const parts = route.segments.map((segmentParts) =>
    segmentParts
      .map((part) =>
        part.dynamic
          ? createPlaceholder(part.content.replace(/^\.\.\./, ''))
          : part.content,
      )
      .join(''),
  );
  const pathname = `/${parts.join('/')}`;
  return config.build.format === 'file'
    ? `${pathname}.html`
    : `${pathname}/index.html`;
}

/** Request-space twin of {@link shellPath}: base-prefixed, same file form. */
export function shellRequestPath(
  route: IntegrationResolvedRoute,
  config: AstroConfig,
): string {
  return `${basePrefix(config)}${shellPath(route, config)}`;
}

/**
 * Collapses a route to its Pages include family: the literal segments before
 * the first dynamic segment, then a wildcard.
 * `/dashboard/community/[identifier]/instance/[instance]` -> `/dashboard/community/*`
 */
export function familyInclude(
  route: IntegrationResolvedRoute,
  config: AstroConfig,
): string {
  const prefix = basePrefix(config);
  const literals: string[] = [];
  for (const segmentParts of route.segments) {
    if (segmentParts.some((part) => part.dynamic)) break;
    literals.push(segmentParts.map((p) => p.content).join(''));
  }
  const head = ['', ...literals].join('/');
  return `${prefix}${head}/*`;
}

/**
 * Drops exact include patterns that are covered by a wildcard sibling
 * (`/games/challenge` under `/games/*`). Cloudflare Pages rejects overlapping
 * rules at deploy time.
 */
export function dropCoveredIncludes(include: string[]): {
  include: string[];
  dropped: string[];
} {
  const splatBases = include
    .filter((entry) => entry.endsWith('/*'))
    .map((splat) => splat.slice(0, -2));

  const covered = (entry: string) =>
    !entry.endsWith('/*') &&
    splatBases.some(
      (base) =>
        entry === base || entry.startsWith(`${base}/`),
    );

  const kept = include.filter((entry) => !covered(entry));
  return { include: kept, dropped: include.filter(covered) };
}

export class RoutesJsonError extends Error {}

/**
 * Builds request-space exclude rules for prerendered pages that sit under a
 * dynamic route family, so the worker never shadows real static assets.
 *
 * Astro's `astro:build:done` page pathnames are root-relative, trailing-
 * slashed, and base-less ('docs/intro/'); they are normalized here and the
 * site base is applied. Budget-capped so the Pages rule limit is respected.
 */
export function staticPageExcludes(input: {
  pathnames: string[];
  /** Base-prefixed family bases (e.g. ['/docs', '/app/users']). */
  familyBases: string[];
  /** Normalized site base prefix ('' or '/app'). */
  base: string;
  /** Maximum number of rules to emit. */
  budget: number;
}): { excludes: string[]; truncated: number } {
  const excludes: string[] = [];
  let truncated = 0;

  for (const raw of input.pathnames) {
    const relative = raw.replace(/^\/+|\/+$/g, '');
    if (!relative || relative.includes('__ACPS_')) continue;
    const full = `${input.base}/${relative}`;
    if (
      !input.familyBases.some(
        (base) => full === base || full.startsWith(`${base}/`),
      )
    ) {
      continue;
    }
    if (excludes.length + 2 > input.budget) {
      truncated++;
      continue;
    }
    excludes.push(full, `${full}/index.html`);
  }

  return { excludes, truncated };
}

/**
 * Assembles `_routes.json`. Throws when the result would be rejected by
 * Cloudflare Pages (rule count/length limits); returns null when there is
 * nothing to route (Pages requires at least one include rule).
 */
export function buildRoutesJson(input: {
  /** Include family per client-dynamic route, from `familyInclude()`. */
  familyIncludes: string[];
  excludePaths: string[];
  includePaths: string[];
  /** Shell paths to exclude so placeholder URLs serve as static assets. */
  shellPaths: string[];
  /** Receives include rules dropped as covered by wildcard siblings. */
  onDropped?: (dropped: string[]) => void;
}): PagesRoutesJson | null {
  const include = new Set<string>([
    ...new Set(input.familyIncludes),
    ...input.includePaths,
  ]);

  const { include: dedupedInclude, dropped } = dropCoveredIncludes([
    ...include,
  ]);
  if (dropped.length > 0) {
    input.onDropped?.(dropped);
  }

  if (dedupedInclude.length === 0) return null;

  const exclude = [...new Set([...input.shellPaths, ...input.excludePaths])];

  const allRules = [...dedupedInclude, ...exclude];
  if (allRules.length > PAGES_RULES_LIMIT) {
    throw new RoutesJsonError(
      `_routes.json would have ${allRules.length} include/exclude rules; Cloudflare Pages allows at most ${PAGES_RULES_LIMIT}. ` +
        'Reduce dynamic route variety or consolidate excludePaths.',
    );
  }
  const tooLong = allRules.filter(
    (rule) => rule.length > PAGES_RULE_MAX_LENGTH,
  );
  if (tooLong.length > 0) {
    throw new RoutesJsonError(
      `_routes.json rules exceed ${PAGES_RULE_MAX_LENGTH} characters: ${tooLong.join(', ')}`,
    );
  }

  return {
    version: 1,
    include: dedupedInclude.sort(),
    exclude: [...new Set(exclude)].sort(),
  };
}
