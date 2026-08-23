import type { AstroIntegration } from 'astro';

/** Options for `cloudflarePagesStatic()`. */
export interface CloudflarePagesStaticOptions {
  /**
   * Extra paths excluded from worker invocation in `_routes.json`.
   * Shells are always excluded automatically. Exclude always wins over
   * include on Cloudflare Pages.
   *
   * @example ['/social-cards/*']
   */
  excludePaths?: string[];

  /**
   * Extra include patterns merged into `_routes.json`, for outer workers
   * that must run on additional routes (e.g. content negotiation over
   * static pages). Dynamic route families are included automatically.
   */
  includePaths?: string[];
}

export type { AstroIntegration };

/** A dynamic, prerendered page that will get a placeholder shell + worker route. */
export interface ClientDynamicRoute {
  /** Astro route pattern, e.g. `/dashboard/community/[identifier]`. */
  route: string;
  /**
   * Anchored RegExp source matching request pathnames (base included).
   * Serialized as `pattern`: this is the runtime contract consumed by
   * `createRouter()`.
   */
  pattern: string;
  /** Dist-root-relative shell asset path, suffix included. */
  shellPath: string;
  /** Parameter names in capture order; rest params keep their bare name. */
  params: string[];
}

/** Shape of `acps-manifest.json`. */
export interface PagesStaticManifest {
  version: number;
  generatedBy: string;
  base: string;
  workerEntry: string;
  routerModule: string;
  include: string[];
  exclude: string[];
  routes: ClientDynamicRoute[];
}

/** Shape of `_routes.json` written for Cloudflare Pages. */
export interface PagesRoutesJson {
  version: 1;
  include: string[];
  exclude: string[];
}
