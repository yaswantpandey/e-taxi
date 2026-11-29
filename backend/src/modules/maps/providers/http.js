'use strict';
const { AppError } = require('../../../lib/response');

const unavailable = () => new AppError(503, 'MAPS_UNAVAILABLE', 'Map service is temporarily unavailable. Please try again.');

// Shared HTTP helper for map providers: fixed base URL (no user-controlled host => no SSRF),
// identifying User-Agent (required by OSM usage policy), hard timeout, JSON size cap.
// Transient failures (network, 5xx, 429) are retried a bounded number of times with backoff.
function createHttpJson({ baseUrl, userAgent, timeoutMs = 6000, maxBytes = 2 * 1024 * 1024, fetchImpl = globalThis.fetch, retries = 1, backoffMs = 1100 }) {
  const base = new URL(baseUrl);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function once(url) {
    let res;
    try {
      res = await fetchImpl(url, {
        headers: { 'User-Agent': userAgent, Accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      return { retry: true, err: unavailable() };
    }
    if (res.status === 429) return { retry: true, err: new AppError(503, 'MAPS_RATE_LIMITED', 'Map service is busy. Please try again shortly.') };
    if (res.status >= 500) return { retry: true, err: unavailable() };
    if (!res.ok) return { retry: false, err: unavailable() };
    const text = await res.text();
    if (text.length > maxBytes) return { retry: false, err: unavailable() };
    try {
      return { data: JSON.parse(text) };
    } catch {
      return { retry: false, err: unavailable() };
    }
  }

  return async function getJson(pathname, params) {
    // Relative to the base path so providers hosted under a prefix (e.g. /routed-car) work.
    const url = new URL(pathname.replace(/^\//, ''), base.href.endsWith('/') ? base : new URL(`${base.href}/`));
    if (url.origin !== base.origin) throw unavailable();
    for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null) url.searchParams.set(k, String(v));
    for (let attempt = 0; ; attempt++) {
      const r = await once(url);
      if (!r.err) return r.data;
      if (!r.retry || attempt >= retries) throw r.err;
      await sleep(backoffMs * (attempt + 1));
    }
  };
}

// Serializes calls with a minimum gap (public Nominatim allows max 1 req/s).
function createThrottle(minGapMs, now = () => Date.now()) {
  let chain = Promise.resolve();
  let last = 0;
  return (fn) => {
    const run = chain.then(async () => {
      const wait = last + minGapMs - now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      last = now();
      return fn();
    });
    chain = run.catch(() => {});
    return run;
  };
}

module.exports = { createHttpJson, createThrottle, unavailable };
