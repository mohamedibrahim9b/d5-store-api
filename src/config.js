require('dotenv').config();

const num = (v, d) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));

const config = {
  env: process.env.NODE_ENV || 'development',
  port: num(process.env.PORT, 8080),
  mongoUri: process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/d5store',
  jwtSecret: process.env.JWT_SECRET || 'dev-only-insecure-secret',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '12h',
  admin: {
    name: process.env.ADMIN_NAME || 'Admin',
    email: (process.env.ADMIN_EMAIL || '').trim().toLowerCase(),
    password: process.env.ADMIN_PASSWORD || '',
  },
  corsOrigins: (process.env.CORS_ORIGINS || '*')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  timezone: process.env.TZ || 'Asia/Riyadh',
  rateLimits: {
    orders: { windowMs: 10 * 60 * 1000, max: num(process.env.RATE_ORDERS_MAX, 12) },
    events: { windowMs: 60 * 1000, max: num(process.env.RATE_EVENTS_MAX, 240) },
    login: { windowMs: 15 * 60 * 1000, max: num(process.env.RATE_LOGIN_MAX, 20) },
  },
};

module.exports = config;
