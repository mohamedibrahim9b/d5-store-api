const Order = require('../models/Order');
const Counter = require('../models/Counter');
const Agent = require('../models/Agent');
const ApiError = require('../utils/ApiError');
const { normalizeSaudiPhone } = require('../utils/phone');
const { priceItems, computeTotals, getStoreSettings } = require('./pricing');
const stock = require('./stock');
const { track } = require('./eventService');

const { ORDER_STATUS } = Order;

const ALLOWED_TRANSITIONS = {
  new: ['awaiting_confirm', 'cancelled'],
  awaiting_confirm: ['confirmed', 'cancelled'],
  confirmed: ['assigned', 'out_for_delivery', 'cancelled'],
  assigned: ['out_for_delivery', 'delivered', 'returned', 'cancelled'],
  out_for_delivery: ['delivered', 'returned', 'cancelled'],
  delivered: ['returned'],
  cancelled: [],
  returned: [],
};

function cleanStr(v, max = 200) {
  return String(v === undefined || v === null ? '' : v).trim().slice(0, max);
}

function validateCustomer(raw = {}) {
  const customer = {
    name: cleanStr(raw.name, 80),
    phone: normalizeSaudiPhone(raw.phone),
    email: cleanStr(raw.email, 120).toLowerCase(),
    city: cleanStr(raw.city, 60),
    district: cleanStr(raw.district, 80),
    address: cleanStr(raw.address, 240),
    notes: cleanStr(raw.notes, 400),
  };
  const errors = {};
  if (customer.name.length < 1) errors.name = 'الاسم مطلوب';
  if (!customer.phone) errors.phone = 'رقم جوال سعودي: 05xxxxxxxx أو +9665xxxxxxxx';
  if (!customer.city) errors.city = 'اختار المدينة';
  // any written address is accepted — only a truly empty box is rejected
  if (customer.address.length < 1) errors.address = 'العنوان مطلوب';
  if (customer.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customer.email)) errors.email = 'البريد غير صحيح';
  if (Object.keys(errors).length) {
    throw ApiError.badRequest('INVALID_CUSTOMER', 'بيانات العميل ناقصة أو غير صحيحة', errors);
  }
  return customer;
}

async function nextOrderNumber() {
  const seq = await Counter.next('orders');
  return 'D5-' + (100000 + seq);
}

async function createOrder(payload, ctx = {}) {
  const customer = validateCustomer(payload.customer);
  const settings = await getStoreSettings();
  const idempotencyKey = cleanStr(payload.idempotencyKey || ctx.idempotencyKey, 120) || null;

  if (idempotencyKey) {
    const existing = await Order.findOne({ idempotencyKey });
    if (existing) return { order: existing, duplicate: true };
  }

  const items = await priceItems(payload.items);
  const totals = computeTotals(items, settings, {
    couponCode: payload.couponCode,
    shippingMethod: payload.shippingMethod,
  });

  await stock.reserveStock(items);

  let order;
  try {
    order = await Order.create({
      orderNumber: await nextOrderNumber(),
      idempotencyKey,
      sessionId: cleanStr(payload.sessionId, 120),
      customer,
      items,
      subtotal: totals.subtotal,
      discount: totals.discount,
      shippingCost: totals.shippingCost,
      vat: totals.vat,
      total: totals.total,
      couponCode: totals.couponCode,
      shippingMethod: totals.shippingMethod,
      payment: 'cod',
      status: 'awaiting_confirm',
      timeline: [
        { status: 'new', by: 'store', at: new Date() },
        { status: 'awaiting_confirm', by: 'store', at: new Date() },
      ],
      ip: ctx.ip || '',
      userAgent: cleanStr(ctx.userAgent, 300),
    });
  } catch (err) {
    await stock.releaseStock(items);
    if (err && err.code === 11000 && idempotencyKey) {
      const existing = await Order.findOne({ idempotencyKey });
      if (existing) return { order: existing, duplicate: true };
    }
    throw err;
  }

  await track({
    sessionId: payload.sessionId || order.orderNumber,
    type: 'order_placed',
    orderId: order._id,
    orderNumber: order.orderNumber,
    meta: { total: order.total, items: order.items.length, city: order.customer.city },
    ip: ctx.ip,
    userAgent: ctx.userAgent,
  });

  try {
    // eslint-disable-next-line global-require
    require('../telegram/bot').notifyAdminNewOrder(order).catch((err) => {
      console.error('[telegram] admin notify crashed for ' + order.orderNumber + ': ' + err.message);
    });
  } catch (e) {
    console.error('[telegram] admin notify crashed: ' + e.message);
  }

  return { order, duplicate: false };
}

function assertTransition(order, nextStatus) {
  if (!ORDER_STATUS.includes(nextStatus)) {
    throw ApiError.badRequest('BAD_STATUS', 'حالة غير معروفة', { nextStatus });
  }
  const allowed = ALLOWED_TRANSITIONS[order.status] || [];
  if (!allowed.includes(nextStatus)) {
    throw ApiError.conflict('BAD_TRANSITION', 'مينفعش أغير الطلب من ' + order.status + ' إلى ' + nextStatus, {
      from: order.status,
      to: nextStatus,
      allowed,
    });
  }
}

async function changeStatus(orderId, nextStatus, opts = {}) {
  const by = opts.by || 'system';
  const note = cleanStr(opts.note, 300);
  const reason = cleanStr(opts.reason, 300);
  const agentId = opts.agentId || null;

  const current = await Order.findById(orderId);
  if (!current) throw ApiError.notFound('ORDER_NOT_FOUND', 'الطلب غير موجود');
  assertTransition(current, nextStatus);

  const set = { status: nextStatus };
  const now = new Date();
  if (nextStatus === 'confirmed') set.confirmedAt = now;
  if (nextStatus === 'delivered') set.deliveredAt = now;
  if (['delivered', 'cancelled', 'returned'].includes(nextStatus)) set.closedAt = now;
  if (nextStatus === 'cancelled' || nextStatus === 'returned') set.cancelReason = reason;
  if (nextStatus === 'assigned') {
    set.agentId = agentId || current.agentId;
    set.assignedAt = now;
  }
  if (['cancelled', 'returned', 'delivered'].includes(nextStatus)) {
    set.stockState = nextStatus === 'cancelled' ? 'released' : nextStatus;
  }

  const updated = await Order.findOneAndUpdate(
    { _id: orderId, status: current.status },
    { $set: set, $push: { timeline: { status: nextStatus, by, note, at: now } } },
    { new: true }
  );
  if (!updated) throw ApiError.conflict('CONCURRENT_UPDATE', 'الطلب اتغير من حد تاني، حدّث الصفحة');

  if (current.stockState === 'reserved') {
    if (nextStatus === 'cancelled') await stock.releaseStock(updated.items);
    if (nextStatus === 'delivered') await stock.settleDelivered(updated.items);
    if (nextStatus === 'returned') await stock.settleReturned(updated.items);
  } else if (current.stockState === 'delivered' && nextStatus === 'returned') {
    /* the pieces left stock at delivery: a return puts them back on the shelf.
       The status guard above (findOneAndUpdate on the previous status) makes this
       run once per order, so a return cannot be counted twice. */
    await stock.restoreReturned(updated.items);
  }

  if (updated.agentId) {
    if (nextStatus === 'delivered') {
      await Agent.updateOne({ _id: updated.agentId }, { $inc: { 'stats.delivered': 1 } });
    } else if (nextStatus === 'cancelled' || nextStatus === 'returned') {
      await Agent.updateOne({ _id: updated.agentId }, { $inc: { 'stats.cancelled': 1 } });
    }
  }

  if (nextStatus === 'confirmed') {
    // push the order to agents of that city on Telegram (no-op without a bot token)
    try {
      // eslint-disable-next-line global-require
      require('../telegram/bot').notifyAgentsNewOrder(updated).catch((err) => {
        console.error('[telegram] agent notify crashed for ' + updated.orderNumber + ': ' + err.message);
      });
    } catch (e) {
      console.error('[telegram] agent notify crashed: ' + e.message);
    }
  }

  /* المندوب اللي ماسك الطلب لازم يعرف إنه اتلغى */
  if (nextStatus === 'cancelled' && updated.agentId) {
    try {
      // eslint-disable-next-line global-require
      require('../telegram/bot').notifyAgentOrderCancelled(updated, reason).catch((err) => {
        console.error('[telegram] cancel notice crashed for ' + updated.orderNumber + ': ' + err.message);
      });
    } catch (e) {
      console.error('[telegram] cancel notice crashed: ' + e.message);
    }
  }

  const eventByStatus = {
    delivered: 'order_delivered',
    cancelled: 'order_cancelled',
    returned: 'returned_after_order',
  };
  if (eventByStatus[nextStatus]) {
    await track({
      sessionId: updated.sessionId || updated.orderNumber,
      type: eventByStatus[nextStatus],
      orderId: updated._id,
      orderNumber: updated.orderNumber,
      meta: { by, reason },
    });
  }

  return updated;
}

async function assignAgent(orderId, agentId, opts = {}) {
  const by = opts.by || 'admin';
  const note = cleanStr(opts.note, 200);
  const agent = await Agent.findById(agentId);
  if (!agent || !agent.active || agent.role !== 'agent') {
    throw ApiError.badRequest('BAD_AGENT', 'المندوب غير موجود أو غير مفعّل');
  }
  const order = await Order.findById(orderId);
  if (!order) throw ApiError.notFound('ORDER_NOT_FOUND', 'الطلب غير موجود');
  if (['delivered', 'cancelled', 'returned'].includes(order.status)) {
    throw ApiError.conflict('ORDER_CLOSED', 'الطلب مقفول');
  }
  const now = new Date();
  const updated = await Order.findOneAndUpdate(
    { _id: orderId, status: order.status },
    {
      $set: { agentId: agent._id, status: 'assigned', assignedAt: now },
      $push: {
        timeline: { status: 'assigned', by, note, at: now },
        assignmentHistory: { action: 'assigned', agentId: agent._id, by, note, at: now },
      },
    },
    { new: true }
  );
  if (!updated) throw ApiError.conflict('CONCURRENT_UPDATE', 'الطلب اتغير من حد تاني');
  await Agent.updateOne({ _id: agent._id }, { $inc: { 'stats.assigned': 1 } });
  return updated;
}

async function claimOrder(orderId, agent, opts = {}) {
  const by = opts.by || 'agent';
  const now = new Date();

  /* المندوب بياخد أوردرات مدينته بس — ومندوب من غير مدينة مبياخدش حاجة */
  const target = await Order.findById(orderId);
  if (!target) throw ApiError.notFound('ORDER_NOT_FOUND', 'الطلب غير موجود');
  if (!agent.city) throw ApiError.forbidden('NO_CITY', 'مفيش مدينة على حسابك، كلّم الأدمن');
  if (target.customer.city !== agent.city) throw ApiError.forbidden('OTHER_CITY', 'الطلب في مدينة تانية');
  /* رسائل واضحة بدل «حد تاني خده» في كل الحالات */
  if (target.status === 'cancelled') throw ApiError.conflict('ORDER_CANCELLED', 'الطلب ده اتلغى خلاص');
  if (['delivered', 'returned'].includes(target.status)) throw ApiError.conflict('ORDER_CLOSED', 'الطلب ده خلص خلاص');
  if (target.agentId) throw ApiError.conflict('ALREADY_TAKEN', 'الطلب اتاخد من حد تاني أو مش متاح');
  if (target.status !== 'confirmed') throw ApiError.conflict('NOT_AVAILABLE', 'الطلب مش متاح للاستلام دلوقتي');

  const updated = await Order.findOneAndUpdate(
    { _id: orderId, status: 'confirmed', agentId: null, 'customer.city': agent.city },
    {
      $set: { agentId: agent._id, status: 'assigned', assignedAt: now },
      $push: {
        timeline: { status: 'assigned', by: by + ':' + agent.email, note: 'استلم الطلب', at: now },
        assignmentHistory: { action: 'claimed', agentId: agent._id, by: by + ':' + agent.email, at: now },
      },
    },
    { new: true }
  );
  if (!updated) throw ApiError.conflict('ALREADY_TAKEN', 'الطلب اتاخد من حد تاني أو مش متاح');
  await Agent.updateOne({ _id: agent._id }, { $inc: { 'stats.assigned': 1 } });
  return updated;
}

async function findOrderForTrack(orderNumber, phone) {
  const num = cleanStr(orderNumber, 40).toUpperCase();
  const normalized = normalizeSaudiPhone(phone);
  if (!num || !normalized) throw ApiError.badRequest('MISSING_TRACK_DATA', 'رقم الطلب والجوال مطلوبين');
  const order = await Order.findOne({ orderNumber: num, 'customer.phone': normalized });
  if (!order) throw ApiError.notFound('ORDER_NOT_FOUND', 'مفيش طلب بالرقم والجوال دول');
  return order;
}

module.exports = {
  createOrder,
  changeStatus,
  assignAgent,
  claimOrder,
  findOrderForTrack,
  assertTransition,
  ALLOWED_TRANSITIONS,
  validateCustomer,
};
