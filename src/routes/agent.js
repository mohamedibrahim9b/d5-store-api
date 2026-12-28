const express = require('express');
const Order = require('../models/Order');
const ApiError = require('../utils/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const { requireAuth, requireRole } = require('../middleware/auth');
const orderService = require('../services/orderService');

const router = express.Router();
router.use(requireAuth, requireRole('agent', 'admin'));

router.get(
  '/orders/available',
  asyncHandler(async (req, res) => {
    const filter = { status: 'confirmed', agentId: null };
    if (req.user.role === 'agent') {
      // an agent only ever sees his own city; without one he sees nothing
      if (!req.user.city) return res.json({ count: 0, orders: [], note: 'مفيش مدينة متسجلة لحسابك، كلّم الأدمن' });
      filter['customer.city'] = req.user.city;
    }
    const orders = await Order.find(filter).sort({ createdAt: 1 }).limit(100);
    res.json({ count: orders.length, orders: orders.map((o) => o.adminView()) });
  })
);

router.get(
  '/orders/mine',
  asyncHandler(async (req, res) => {
    const orders = await Order.find({ agentId: req.user._id, status: { $nin: ['delivered', 'cancelled', 'returned'] } })
      .sort({ assignedAt: -1 })
      .limit(100);
    const history = await Order.find({ agentId: req.user._id, status: { $in: ['delivered', 'cancelled', 'returned'] } })
      .sort({ updatedAt: -1 })
      .limit(30);
    res.json({
      active: orders.map((o) => o.adminView()),
      history: history.map((o) => o.adminView()),
    });
  })
);

router.post(
  '/orders/:id/claim',
  asyncHandler(async (req, res) => {
    const order = await orderService.claimOrder(req.params.id, req.user);
    res.json({ order: order.adminView() });
  })
);

router.post(
  '/orders/:id/status',
  asyncHandler(async (req, res) => {
    const order = await Order.findById(req.params.id);
    if (!order) throw ApiError.notFound('ORDER_NOT_FOUND', 'الطلب غير موجود');
    if (req.user.role === 'agent' && String(order.agentId) !== String(req.user._id)) {
      throw ApiError.forbidden('NOT_YOUR_ORDER', 'الطلب مش بتاعك');
    }
    const allowed = ['out_for_delivery', 'delivered', 'returned'];
    if (!allowed.includes(req.body.status)) throw ApiError.forbidden('BAD_STATUS', 'الحالة دي مش من صلاحيتك');
    const updated = await orderService.changeStatus(req.params.id, req.body.status, {
      by: 'agent:' + req.user.email,
      note: req.body.note,
      reason: req.body.reason,
    });
    res.json({ order: updated.adminView() });
  })
);

module.exports = router;
