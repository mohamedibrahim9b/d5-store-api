const express = require('express');
const Product = require('../models/Product');
const Order = require('../models/Order');
const Agent = require('../models/Agent');
const Setting = require('../models/Setting');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const { requireAuth, requireRole } = require('../middleware/auth');
const orderService = require('../services/orderService');
const stats = require('../services/statsService');

const router = express.Router();
router.use(requireAuth, requireRole('admin'));

/* ---------- orders ---------- */
router.get(
  '/orders',
  asyncHandler(async (req, res) => {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));
    const filter = {};
    if (req.query.status) filter.status = req.query.status;
    if (req.query.city) filter['customer.city'] = req.query.city;
    if (req.query.agentId) filter.agentId = req.query.agentId;
    if (req.query.q) {
      const q = String(req.query.q).trim();
      filter.$or = [
        { orderNumber: new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') },
        { 'customer.phone': new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) },
        { 'customer.name': new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) },
      ];
    }
    if (req.query.from || req.query.to) {
      filter.createdAt = {};
      if (req.query.from) filter.createdAt.$gte = new Date(req.query.from);
      if (req.query.to) filter.createdAt.$lte = new Date(req.query.to);
    }
    const [total, orders] = await Promise.all([
      Order.countDocuments(filter),
      Order.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).populate('agentId', 'name city'),
    ]);
    res.json({ total, page, pages: Math.ceil(total / limit), orders: orders.map((o) => o.adminView()) });
  })
);

router.get(
  '/orders/:id',
  asyncHandler(async (req, res) => {
    const order = await Order.findById(req.params.id).populate('agentId', 'name city phone');
    if (!order) throw ApiError.notFound('ORDER_NOT_FOUND', 'الطلب غير موجود');
    res.json({ order: order.adminView(), agent: order.agentId });
  })
);

router.patch(
  '/orders/:id/status',
  asyncHandler(async (req, res) => {
    const order = await orderService.changeStatus(req.params.id, req.body.status, {
      by: 'admin:' + req.user.email,
      note: req.body.note,
      reason: req.body.reason,
    });
    res.json({ order: order.adminView() });
  })
);

router.post(
  '/orders/:id/assign',
  asyncHandler(async (req, res) => {
    const order = await orderService.assignAgent(req.params.id, req.body.agentId, {
      by: 'admin:' + req.user.email,
    });
    res.json({ order: order.adminView() });
  })
);

/* ---------- agents ---------- */
router.get(
  '/agents',
  asyncHandler(async (req, res) => {
    const agents = await Agent.find({ role: 'agent' }).sort({ createdAt: -1 });
    res.json({ agents: agents.map((a) => a.publicView()) });
  })
);

router.post(
  '/agents',
  asyncHandler(async (req, res) => {
    const { name, email, phone, city, password } = req.body || {};
    if (!name || !email) throw ApiError.badRequest('MISSING_FIELDS', 'الاسم والإيميل مطلوبين');
    if (!password || String(password).length < 8) {
      throw ApiError.badRequest('WEAK_PASSWORD', 'كلمة سر مبدئية ٨ حروف على الأقل');
    }
    const exists = await Agent.findOne({ email: String(email).toLowerCase() });
    if (exists) throw ApiError.conflict('EMAIL_TAKEN', 'الإيميل مستخدم بالفعل');
    const agent = new Agent({ name, email, phone: phone || '', city: city || '', role: 'agent', mustChangePassword: true });
    await agent.setPassword(password);
    await agent.save();
    res.status(201).json({ agent: agent.publicView() });
  })
);

router.patch(
  '/agents/:id',
  asyncHandler(async (req, res) => {
    const agent = await Agent.findById(req.params.id);
    if (!agent) throw ApiError.notFound('AGENT_NOT_FOUND', 'المندوب غير موجود');
    for (const field of ['name', 'phone', 'city']) {
      if (req.body[field] !== undefined) agent[field] = String(req.body[field]).slice(0, 120);
    }
    if (req.body.active !== undefined) agent.active = Boolean(req.body.active);
    if (req.body.password) {
      if (String(req.body.password).length < 8) throw ApiError.badRequest('WEAK_PASSWORD', 'كلمة السر قصيرة');
      await agent.setPassword(req.body.password);
      agent.mustChangePassword = true;
    }
    await agent.save();
    res.json({ agent: agent.publicView() });
  })
);

/* ---------- products ---------- */
router.get(
  '/products',
  asyncHandler(async (req, res) => {
    const products = await Product.find({}).sort({ sortOrder: 1, sku: 1 });
    res.json({ products: products.map((p) => p.publicView()) });
  })
);

router.patch(
  '/products/:sku',
  asyncHandler(async (req, res) => {
    const product = await Product.findOne({ sku: req.params.sku });
    if (!product) throw ApiError.notFound('PRODUCT_NOT_FOUND', 'المنتج غير موجود');
    if (req.body.price !== undefined) product.price = Math.max(0, Number(req.body.price) || 0);
    if (req.body.oldPrice !== undefined) product.oldPrice = req.body.oldPrice === null ? null : Math.max(0, Number(req.body.oldPrice) || 0);
    if (req.body.stock !== undefined) {
      const next = Math.max(0, Math.floor(Number(req.body.stock) || 0));
      if (next < product.reserved) throw ApiError.conflict('STOCK_BELOW_RESERVED', 'في وحدات محجوزة، الستوك مينفعش يقل عنها');
      product.stock = next;
    }
    if (req.body.active !== undefined) product.active = Boolean(req.body.active);
    if (req.body.nameAr !== undefined) product.nameAr = String(req.body.nameAr).slice(0, 120);
    if (req.body.nameEn !== undefined) product.nameEn = String(req.body.nameEn).slice(0, 120);
    if (req.body.desc !== undefined) product.desc = String(req.body.desc).slice(0, 600);
    if (req.body.category !== undefined) product.category = String(req.body.category).slice(0, 60);
    if (req.body.glbPath !== undefined) product.glbPath = String(req.body.glbPath).slice(0, 300);
    if (req.body.slot !== undefined) {
      const raw = req.body.slot;
      if (raw === null || raw === '' || raw === 0) product.slot = null;
      else {
        const n = Math.floor(Number(raw));
        if (!Number.isFinite(n) || n < 1 || n > 120) throw ApiError.badRequest('BAD_SLOT', 'مكان المعرض من ١ لـ ١٢٠');
        product.slot = n;
      }
    }
    await product.save();
    res.json({ product: product.publicView() });
  })
);

router.post(
  '/products',
  asyncHandler(async (req, res) => {
    const b = req.body || {};
    const sku = String(b.sku || '').trim().toUpperCase();
    const nameAr = String(b.nameAr || '').trim();
    if (!sku) throw ApiError.badRequest('SKU_REQUIRED', 'رمز المنتج (SKU) مطلوب');
    if (!nameAr) throw ApiError.badRequest('NAME_REQUIRED', 'اسم المنتج مطلوب');
    if (await Product.findOne({ sku })) throw ApiError.conflict('SKU_TAKEN', 'الرمز ده مستخدم بالفعل', { sku });
    const slotRaw = b.slot;
    let slot = null;
    if (slotRaw !== undefined && slotRaw !== null && slotRaw !== '' && Number(slotRaw) !== 0) {
      const n = Math.floor(Number(slotRaw));
      if (!Number.isFinite(n) || n < 1 || n > 120) throw ApiError.badRequest('BAD_SLOT', 'مكان المعرض من ١ لـ ١٢٠');
      slot = n;
    }
    const product = await Product.create({
      sku,
      nameAr,
      nameEn: String(b.nameEn || '').slice(0, 120),
      desc: String(b.desc || '').slice(0, 600),
      price: Math.max(0, Number(b.price) || 0),
      oldPrice: b.oldPrice === undefined || b.oldPrice === null || b.oldPrice === '' ? null : Math.max(0, Number(b.oldPrice) || 0),
      stock: Math.max(0, Math.floor(Number(b.stock) || 0)),
      glbPath: String(b.glbPath || '').slice(0, 300),
      slot,
      category: String(b.category || '').slice(0, 60),
      active: b.active === undefined ? true : Boolean(b.active),
      sortOrder: Number(b.sortOrder) || 0,
    });
    res.status(201).json({ product: product.publicView() });
  })
);

/* ---------- settings ---------- */
router.get(
  '/settings',
  asyncHandler(async (req, res) => {
    const s = await Setting.getStore();
    res.json({ settings: s });
  })
);

router.patch(
  '/settings',
  asyncHandler(async (req, res) => {
    const s = await Setting.getStore();
    const body = req.body || {};
    for (const field of ['storeName', 'currencyLabel', 'whatsapp']) {
      if (body[field] !== undefined) s[field] = String(body[field]).slice(0, 120);
    }
    if (body.taxRate !== undefined) s.taxRate = Math.max(0, Math.min(1, Number(body.taxRate) || 0));
    if (Array.isArray(body.shipping)) s.shipping = body.shipping;
    if (Array.isArray(body.cities)) s.cities = body.cities;
    if (body.discounts && typeof body.discounts === 'object') {
      s.discounts = body.discounts;
      s.markModified('discounts');
    }
    await s.save();
    res.json({ settings: s });
  })
);

/* ---------- stats ---------- */
router.get('/stats/overview', asyncHandler(async (req, res) => res.json(await stats.overview())));
router.get('/stats/funnel', asyncHandler(async (req, res) => res.json(await stats.funnel(Number(req.query.days) || 30))));
router.get('/stats/products', asyncHandler(async (req, res) => res.json(await stats.topProducts(Number(req.query.days) || 30))));
router.get('/stats/agents', asyncHandler(async (req, res) => res.json({ agents: await stats.agentPerformance() })));

module.exports = router;
