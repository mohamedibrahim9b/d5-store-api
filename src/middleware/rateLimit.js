const buckets = new Map();

function rateLimit({ windowMs, max, key = 'ip' }) {
  return (req, res, next) => {
    const id = `${req.baseUrl}${req.path}|${req[key] || req.ip}`;
    const now = Date.now();
    let bucket = buckets.get(id);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(id, bucket);
    }
    bucket.count += 1;
    if (bucket.count > max) {
      res.set('Retry-After', String(Math.ceil((bucket.resetAt - now) / 1000)));
      return next(require('../utils/ApiError').conflict('RATE_LIMITED', 'محاولات كثيرة، جرّب بعد شوية'));
    }
    next();
  };
}

// housekeeping so the map does not grow forever
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
}, 60 * 1000).unref();

module.exports = { rateLimit };
