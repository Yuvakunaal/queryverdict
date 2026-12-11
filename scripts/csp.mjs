// Content-Security-Policy for the production page, delivered as a <meta> tag because GitHub
// Pages cannot send response headers (docs/ARCHITECTURE.md §19, §24 V2). A document's meta CSP
// does not govern a same-origin dedicated worker (§24 V3), so it is defence in depth for the
// page only; the engine lockdown (M02) is the primary network control.
// 'wasm-unsafe-eval' is required by DuckDB-WASM (M02).
export const CSP_DIRECTIVES = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self'",
  "connect-src 'self'",
  "img-src 'self' data: blob:",
  "style-src 'self' 'unsafe-inline'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
];

export const CSP = CSP_DIRECTIVES.join('; ');

/**
 * The path the site is served under (docs/ARCHITECTURE.md §20). By default the GitHub Pages
 * project subpath, or the domain root on a Vercel build. `QV_BASE_PATH` sets any other: `/` for a
 * custom domain. A build made for one path opens blank when served from another (P-144).
 *
 * @param {Record<string, string | undefined>} env
 * @returns {string} the path, starting and ending with a slash
 */
export function basePath(env) {
  const wanted = env.QV_BASE_PATH?.trim() || (env.VERCEL ? '/' : '/queryverdict/');
  const inner = wanted.replace(/^\/+|\/+$/g, '');
  if (!/^[A-Za-z0-9._~-]*(\/[A-Za-z0-9._~-]+)*$/.test(inner) || inner.split('/').some((p) => p === '.' || p === '..')) {
    throw new Error(`QV_BASE_PATH must be a path such as / or /tools/queryverdict/ (got ${JSON.stringify(wanted)})`);
  }
  return inner ? `/${inner}/` : '/';
}

export const BASE_PATH = basePath(process.env);
