const Event = require('../models/Event');

async function track(event) {
  const doc = {
    sessionId: String(event.sessionId || '').slice(0, 120),
    type: event.type,
    sku: event.sku || null,
    orderId: event.orderId || null,
    orderNumber: event.orderNumber || null,
    meta: event.meta || {},
    ts: event.ts ? new Date(event.ts) : new Date(),
    ip: event.ip || '',
    userAgent: (event.userAgent || '').slice(0, 300),
  };
  if (!doc.sessionId) return null;
  try {
    return await Event.create(doc);
  } catch (err) {
    // analytics must never break a customer flow
    console.error('[event] failed', err.message);
    return null;
  }
}

async function trackMany(events, base = {}) {
  const docs = (events || []).slice(0, 100).map((e) => ({
    sessionId: String(e.sessionId || base.sessionId || '').slice(0, 120),
    type: e.type,
    sku: e.sku || null,
    orderNumber: e.orderNumber || null,
    meta: e.meta || {},
    ts: e.ts ? new Date(e.ts) : new Date(),
    ip: base.ip || '',
    userAgent: (base.userAgent || '').slice(0, 300),
  }));
  const valid = docs.filter((d) => d.sessionId && d.type);
  if (!valid.length) return 0;
  try {
    const res = await Event.insertMany(valid, { ordered: false });
    return res.length;
  } catch (err) {
    console.error('[event] batch failed', err.message);
    return 0;
  }
}

module.exports = { track, trackMany };
