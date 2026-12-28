const jwt = require('jsonwebtoken');
const config = require('../config');
const Agent = require('../models/Agent');
const ApiError = require('../utils/ApiError');

function signToken(agent) {
  return jwt.sign(
    { sub: String(agent._id), role: agent.role, city: agent.city || '' },
    config.jwtSecret,
    { expiresIn: config.jwtExpiresIn }
  );
}

async function requireAuth(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    if (!token) throw ApiError.unauthorized('NO_TOKEN', 'مطلوب تسجيل الدخول');
    let payload;
    try {
      payload = jwt.verify(token, config.jwtSecret);
    } catch (e) {
      throw ApiError.unauthorized('BAD_TOKEN', 'الجلسة منتهية، سجّل الدخول تاني');
    }
    const agent = await Agent.findById(payload.sub);
    if (!agent || !agent.active) throw ApiError.unauthorized('INACTIVE_USER', 'الحساب غير مفعّل');
    req.user = agent;
    next();
  } catch (err) {
    next(err);
  }
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return next(ApiError.unauthorized('NO_USER'));
    if (!roles.includes(req.user.role)) return next(ApiError.forbidden('FORBIDDEN', 'مالكش صلاحية'));
    next();
  };
}

module.exports = { signToken, requireAuth, requireRole };
