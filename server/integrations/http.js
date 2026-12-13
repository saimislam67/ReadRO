const crypto = require("crypto");

const responseCache = new Map();
const requestTimes = new Map();
const DEFAULT_TTL_MS = 15 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 15000;
const MAX_RETRIES = 2;

function isAllowedHttpsUrl(value, allowedHosts) {
  if (typeof value !== "string" || !value.trim()) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return false;
    if (!Array.isArray(allowedHosts) || !allowedHosts.length) return false;
    return allowedHosts.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`));
  } catch {
    return false;
  }
}

function requireAllowedHttpsUrl(value, allowedHosts, label = "Provider URL") {
  if (!isAllowedHttpsUrl(value, allowedHosts)) {
    throw new Error(`${label} must use HTTPS and an approved provider host.`);
  }
  return new URL(value);
}

function cacheKey(provider, method, url, body) {
  return crypto.createHash("sha256")
    .update(`${provider}\n${method}\n${url}\n${body || ""}`)
    .digest("hex");
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function responseRetryMs(response, now) {
  const retryAfter = response.headers?.get?.("retry-after");
  if (!retryAfter) return 1000;
  const seconds = Number(retryAfter);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const time = Date.parse(retryAfter);
  return Number.isFinite(time) ? Math.max(0, time - now()) : 1000;
}

async function fetchProvider(provider, value, options = {}) {
  const {
    allowedHosts,
    method = "GET",
    body,
    headers = {},
    responseType = "json",
    ttlMs = DEFAULT_TTL_MS,
    minIntervalMs = 1000,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxRetries = MAX_RETRIES,
    fetchImpl = globalThis.fetch,
    now = Date.now,
    sleep = wait,
    cache = responseCache,
    rateState = requestTimes,
    useCache = method === "GET"
  } = options;
  const url = requireAllowedHttpsUrl(value, allowedHosts, provider);
  if (typeof fetchImpl !== "function") throw new Error(`${provider} request is unavailable in this Node runtime.`);
  const requestBody = body == null ? undefined : typeof body === "string" ? body : JSON.stringify(body);
  const key = cacheKey(provider, method, url.toString(), requestBody);
  const cached = cache.get(key);
  if (useCache && cached && cached.expiresAt > now()) return clone(cached.value);
  if (cached) cache.delete(key);

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const lastRequestAt = rateState.get(provider) || 0;
    const delay = Math.max(0, lastRequestAt + minIntervalMs - now());
    if (delay) await sleep(delay);
    rateState.set(provider, now());

    let response;
    let requestUrl = url;
    for (let redirectCount = 0; ; redirectCount++) {
      try {
        response = await fetchImpl(requestUrl.toString(), {
          method,
          headers: {
            Accept: responseType === "text" ? "application/atom+xml, application/xml, text/xml;q=0.9" : "application/json",
            "User-Agent": "ReadRo catalogue reader/1.0",
            ...headers
          },
          body: requestBody,
          redirect: "manual",
          signal: AbortSignal.timeout(timeoutMs)
        });
      } catch (error) {
        throw new Error(`${provider} request failed: ${error?.name === "TimeoutError" ? "request timed out" : "network error"}`);
      }
      if (![301, 302, 303, 307, 308].includes(response.status)) break;
      const location = response.headers?.get?.("location");
      if (!location) break;
      if (redirectCount >= 3) throw new Error(`${provider} exceeded the redirect limit.`);
      if (method !== "GET" && [301, 302, 303].includes(response.status)) {
        throw new Error(`${provider} returned an unsupported redirect.`);
      }
      try {
        requestUrl = requireAllowedHttpsUrl(new URL(location, requestUrl).toString(), allowedHosts, provider);
      } catch {
        throw new Error(`${provider} redirected outside its approved provider hosts.`);
      }
    }

    if ((response.status === 429 || [500, 502, 503, 504].includes(response.status)) && attempt < maxRetries) {
      await sleep(response.status === 429 ? responseRetryMs(response, now) : 500 * (2 ** attempt));
      continue;
    }
    if (!response.ok) throw new Error(`${provider} returned HTTP ${response.status}.`);

    let result;
    try {
      const text = await response.text();
      result = responseType === "text" ? text : JSON.parse(text);
    } catch {
      throw new Error(`${provider} returned an invalid ${responseType === "text" ? "feed" : "JSON"} response.`);
    }
    if (useCache && ttlMs > 0) {
      if (cache.size >= 500) cache.delete(cache.keys().next().value);
      cache.set(key, { value: result, expiresAt: now() + ttlMs });
    }
    return clone(result);
  }
  throw new Error(`${provider} request failed after retrying.`);
}

function resetHttpState() {
  responseCache.clear();
  requestTimes.clear();
}

module.exports = {
  fetchProvider,
  isAllowedHttpsUrl,
  requireAllowedHttpsUrl,
  resetHttpState,
  responseCache,
  requestTimes
};
