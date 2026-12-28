const express = require('express');
const Agent = require('../models/Agent');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const { signToken, requireAuth } = require('../middleware/auth');
const { rateLimit } = require('../middleware/rateLimit');
const config = require('../config');

const router = express.Router();

/* brute-force guard: 5 wrong passwords in 15 minutes blocks that email+IP for 15 minutes */
const MAX_FAILS = 5;
const FAIL_WINDOW = 15 * 60 * 1000;
const BLOCK_FOR = 15 * 60 * 1000;
const attempts = new Map();

function attemptKey(req, email) {
  return (req.ip || 'ip') + '|' + email;
}

function blockedFor(key) {
  const rec = attempts.get(key);
  if (!rec || !rec.blockedUntil) return 0;
  const left = rec.blockedUntil - Date.now();
  if (left <= 0) {
    attempts.delete(key);
    return 0;
  }
  return left;
}

function recordFailure(key) {
  const now = Date.now();
  const rec = attempts.get(key) || { count: 0, firstAt: now, blockedUntil: 0 };
  if (now - rec.firstAt > FAIL_WINDOW) {
    rec.count = 0;
    rec.firstAt = now;
  }
  rec.count += 1;
  if (rec.count >= MAX_FAILS) rec.blockedUntil = now + BLOCK_FOR;
  attempts.set(key, rec);
}

setInterval(() => {
  const now = Date.now();
  for (const [k, v] of attempts) {
    if ((v.blockedUntil && v.blockedUntil <= now) || now - v.firstAt > FAIL_WINDOW) attempts.delete(k);
  }
}, 5 * 60 * 1000).unref();

router.post(
  '/login',
  rateLimit({ ...config.rateLimits.login, key: 'ip' }),
  asyncHandler(async (req, res) => {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    if (!email || !password) throw ApiError.badRequest('MISSING_CREDENTIALS', 'الإيميل وكلمة السر مطلوبين');

    const key = attemptKey(req, email);
    const left = blockedFor(key);
    if (left) {
      res.set('Retry-After', String(Math.ceil(left / 1000)));
      throw new ApiError(429, 'TOO_MANY_ATTEMPTS', 'محاولات دخول كثيرة. جرّب تاني بعد ' + Math.ceil(left / 60000) + ' دقيقة');
    }

    const agent = await Agent.findOne({ email });
    if (!agent || !agent.active || !(await agent.checkPassword(password))) {
      recordFailure(key);
      throw ApiError.unauthorized('BAD_CREDENTIALS', 'الإيميل أو كلمة السر غلط');
    }
    attempts.delete(key);
    agent.lastLoginAt = new Date();
    await agent.save();
    res.json({ token: signToken(agent), user: agent.publicView() });
  })
);

router.get(
  '/me',
  requireAuth,
  asyncHandler(async (req, res) => {
    res.json({ user: req.user.publicView() });
  })
);

router.post(
  '/change-password',
  requireAuth,
  asyncHandler(async (req, res) => {
    const current = String(req.body.currentPassword || '');
    const next = String(req.body.newPassword || '');
    if (next.length < 8) throw ApiError.badRequest('WEAK_PASSWORD', 'كلمة السر الجديدة لازم ٨ حروف على الأقل');
    if (!(await req.user.checkPassword(current))) throw ApiError.unauthorized('BAD_CREDENTIALS', 'كلمة السر الحالية غلط');
    await req.user.setPassword(next);
    req.user.mustChangePassword = false;
    await req.user.save();
    res.json({ ok: true });
  })
);

module.exports = router;
