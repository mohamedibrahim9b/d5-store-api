const express = require('express');
const Product = require('../models/Product');
const Order = require('../models/Order');
const Setting = require('../models/Setting');
const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../utils/ApiError');
const config = require('../config');
const { rateLimit } = require('../middleware/rateLimit');
const orderService = require('../services/orderService');
const pricing = require('../services/pricing');
const { trackMany } = require('../services/eventService');
const { normalizeSaudiPhone } = require('../utils/phone');
const { ORDER_STATUS_AR } = require('../models/Order');
const { EVENT_TYPES } = require('../models/Event');

const router = express.Router();

router.get(
  '/products',
  asyncHandler(async (req, res) => {
    const products = await Product.find({ active: true }).sort({ sortOrder: 1, sku: 1 });
    res.json({ count: products.length, products: products.map((p) => p.publicView()) });
  })
);

router.get(
  '/settings',
  asyncHandler(async (req, res) => {
    const s = await Setting.getStore();
    res.json({
      storeName: s.storeName,
      currency: s.currency,
      currencyLabel: s.currencyLabel,
      taxRate: s.taxRate,
      whatsapp: s.whatsapp,
      shipping: (s.shipping || []).filter((x) => x.active !== false),
      cities: s.cities,
      freeShippingThreshold: s.freeShippingThreshold,
    });
  })
);

/* حساب السلة على السيرفر — نفس دالة حساب الأوردر، عشان العميل ما يحسبش حاجة بنفسه */
router.post(
  '/orders/quote',
  rateLimit({ ...config.rateLimits.events, key: 'ip' }),
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const items = await pricing.priceItems(body.items);
    const totals = pricing.computeTotals(items, await pricing.getStoreSettings(), {
      couponCode: body.couponCode,
      shippingMethod: body.shippingMethod,
    });
    res.json({
      items: items.map((i) => ({ sku: i.sku, name: i.name, price: i.price, qty: i.qty })),
      totals,
    });
  })
);

router.post(
  '/orders',
  rateLimit({ ...config.rateLimits.orders, key: 'ip' }),
  asyncHandler(async (req, res) => {
    const { order, duplicate } = await orderService.createOrder(req.body || {}, {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
      idempotencyKey: req.headers['idempotency-key'],
    });
    res.status(duplicate ? 200 : 201).json({ order: order.publicView(), duplicate });
  })
);

router.get(
  '/orders/track',
  rateLimit({ windowMs: 5 * 60 * 1000, max: 60, key: 'ip' }),
  asyncHandler(async (req, res) => {
    const order = await orderService.findOrderForTrack(req.query.orderNumber, req.query.phone);
    res.json({ order: order.publicView() });
  })
);

/* a customer's own orders, looked up by his phone number only */
router.get(
  '/orders/mine',
  rateLimit({ windowMs: 5 * 60 * 1000, max: 40, key: 'ip' }),
  asyncHandler(async (req, res) => {
    const phone = normalizeSaudiPhone(req.query.phone);
    if (!phone) throw ApiError.badRequest('BAD_PHONE', 'رقم الجوال غير صحيح');
    const orders = await Order.find({ 'customer.phone': phone }).sort({ createdAt: -1 }).limit(50);
    res.json({
      count: orders.length,
      orders: orders.map((o) => ({
        orderNumber: o.orderNumber,
        status: o.status,
        statusAr: ORDER_STATUS_AR[o.status] || o.status,
        createdAt: o.createdAt,
        total: o.total,
        currency: o.currency,
        itemsCount: o.items.reduce((sum, i) => sum + i.qty, 0),
        city: o.customer.city,
      })),
    });
  })
);

router.post(
  '/events',
  rateLimit({ ...config.rateLimits.events, key: 'ip' }),
  asyncHandler(async (req, res) => {
    const events = Array.isArray(req.body.events) ? req.body.events : [];
    const allowed = new Set(EVENT_TYPES.filter((t) => !t.startsWith('order_') && t !== 'returned_after_order'));
    const clean = events.filter((e) => e && allowed.has(e.type));
    if (!clean.length) throw ApiError.badRequest('NO_EVENTS', 'مفيش أحداث صالحة');
    const count = await trackMany(clean, {
      sessionId: req.body.sessionId,
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
    res.status(202).json({ accepted: count });
  })
);

module.exports = router;
