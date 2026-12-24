// Keeps the answers of the busiest public pages in memory for 30 seconds, so
// most visits do not wait for the database. Any change made through the API
// (order, product edit, settings...) empties the cache at once.
const CACHED_PATHS = ["/products", "/ai/deals", "/settings"];
const TTL_MS = 30 * 1000;
const MAX_ENTRIES = 200;

const store = new Map();
let version = 0;

const clearCache = () => {
  version++;
  store.clear();
};

function apiCache(req, res, next) {
  // Cart changes do not alter anything that is cached
  if (req.path === "/cart" || req.path.startsWith("/cart/")) return next();
  if (req.method !== "GET") {
    clearCache();
    res.on("finish", clearCache);
    return next();
  }
  if (!CACHED_PATHS.includes(req.path)) return next();

  const key = req.originalUrl;
  const hit = store.get(key);
  if (hit && hit.expires > Date.now()) return res.json(hit.body);

  const startVersion = version;
  const send = res.json.bind(res);
  res.json = (body) => {
    // do not store errors, or data read while something was being changed
    if (res.statusCode === 200 && startVersion === version) {
      if (store.size >= MAX_ENTRIES) store.clear();
      store.set(key, { body, expires: Date.now() + TTL_MS });
    }
    return send(body);
  };
  next();
}

module.exports = { apiCache };
