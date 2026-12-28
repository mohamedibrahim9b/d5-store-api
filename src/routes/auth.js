const express = require('express');
const Agent = require('../models/Agent');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const { signToken, requireAuth } = require('../middleware/auth');
const { rateLimit } = require('../middleware/rateLimit');
const config = require('../config');

const router = express.Router();

router.post(
  '/login',
  rateLimit({ ...config.rateLimits.login, key: 'ip' }),
  asyncHandler(async (req, res) => {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    if (!email || !password) throw ApiError.badRequest('MISSING_CREDENTIALS', 'الإيميل وكلمة السر مطلوبين');
    const agent = await Agent.findOne({ email });
    if (!agent || !agent.active || !(await agent.checkPassword(password))) {
      throw ApiError.unauthorized('BAD_CREDENTIALS', 'الإيميل أو كلمة السر غلط');
    }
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
