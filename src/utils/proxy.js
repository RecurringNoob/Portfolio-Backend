/**
 * src/utils/proxy.js
 * Parses the TRUST_PROXY env var into a value Fastify's `trustProxy` option accepts.
 *
 * With `true`, Fastify trusts the whole X-Forwarded-For chain, so a client can send its own
 * header and appear as any IP (this only defeats the per-IP limit; the global and daily limits
 * still hold). A hop count such as `1` trusts exactly that many proxies and is safer once you
 * know how many sit in front of the app.
 *
 * @param {string|undefined} value     "true" | "false" | "<hops>" | undefined
 * @param {boolean} fallback           used when unset or invalid
 * @returns {boolean|number}
 */
export function parseTrustProxy(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const v = String(value).trim().toLowerCase();
  if (v === 'true')  return true;
  if (v === 'false') return false;
  const hops = Number(v);
  return Number.isInteger(hops) && hops >= 0 ? hops : fallback;
}
