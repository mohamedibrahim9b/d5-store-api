const Order = require('../models/Order');
const Event = require('../models/Event');
const Agent = require('../models/Agent');

function startOfToday() {
  const now = new Date();
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d;
}

async function overview() {
  const since = startOfToday();
  const [byStatus, todayAgg, deliveredAgg] = await Promise.all([
    Order.aggregate([{ $group: { _id: '$status', count: { $sum: 1 }, total: { $sum: '$total' } } }]),
    Order.aggregate([
      { $match: { createdAt: { $gte: since } } },
      { $group: { _id: null, count: { $sum: 1 }, total: { $sum: '$total' } } },
    ]),
    Order.aggregate([
      { $match: { status: 'delivered' } },
      { $group: { _id: null, count: { $sum: 1 }, total: { $sum: '$total' } } },
    ]),
  ]);

  const statusCounts = {};
  for (const s of Order.ORDER_STATUS) statusCounts[s] = 0;
  for (const row of byStatus) statusCounts[row._id] = row.count;

  const today = todayAgg[0] || { count: 0, total: 0 };
  const delivered = deliveredAgg[0] || { count: 0, total: 0 };

  return {
    today: { orders: today.count, value: Math.round(today.total * 100) / 100 },
    statusCounts,
    statusLabels: Order.ORDER_STATUS_AR,
    openOrders:
      statusCounts.new + statusCounts.awaiting_confirm + statusCounts.confirmed + statusCounts.assigned + statusCounts.out_for_delivery,
    delivered: { orders: delivered.count, revenue: Math.round(delivered.total * 100) / 100 },
    totalOrders: Object.values(statusCounts).reduce((a, b) => a + b, 0),
  };
}

async function funnel(days = 30) {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const rows = await Event.aggregate([
    { $match: { ts: { $gte: since } } },
    { $group: { _id: { sessionId: '$sessionId', type: '$type' } } },
    { $group: { _id: '$_id.sessionId', types: { $push: '$_id.type' } } },
  ]);

  const out = {
    sessions: rows.length,
    viewed: 0,
    addedToCart: 0,
    startedCheckout: 0,
    ordered: 0,
    browsedNoOrder: 0,
    cartNoOrder: 0,
    checkoutNoOrder: 0,
  };
  for (const s of rows) {
    const types = new Set(s.types);
    const ordered = types.has('order_placed');
    if (types.has('product_view')) out.viewed += 1;
    if (types.has('add_to_cart')) out.addedToCart += 1;
    if (types.has('checkout_start')) out.startedCheckout += 1;
    if (ordered) out.ordered += 1;
    if (types.has('product_view') && !ordered) out.browsedNoOrder += 1;
    if (types.has('add_to_cart') && !ordered) out.cartNoOrder += 1;
    if (types.has('checkout_start') && !ordered) out.checkoutNoOrder += 1;
  }
  out.conversionRate = out.sessions ? Math.round((out.ordered / out.sessions) * 10000) / 100 : 0;
  return out;
}

async function topProducts(days = 30, limit = 10) {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const [views, sold, cancelled] = await Promise.all([
    Event.aggregate([
      { $match: { type: 'product_view', ts: { $gte: since }, sku: { $ne: null } } },
      { $group: { _id: '$sku', count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: limit },
    ]),
    Order.aggregate([
      { $match: { createdAt: { $gte: since }, status: { $ne: 'cancelled' } } },
      { $unwind: '$items' },
      {
        $group: {
          _id: '$items.sku',
          name: { $first: '$items.name' },
          qty: { $sum: '$items.qty' },
          value: { $sum: { $multiply: ['$items.price', '$items.qty'] } },
        },
      },
      { $sort: { qty: -1 } },
      { $limit: limit },
    ]),
    Order.aggregate([
      { $match: { createdAt: { $gte: since }, status: { $in: ['cancelled', 'returned'] } } },
      { $unwind: '$items' },
      { $group: { _id: '$items.sku', qty: { $sum: '$items.qty' } } },
      { $sort: { qty: -1 } },
      { $limit: limit },
    ]),
  ]);
  return { views, sold, cancelled };
}

async function agentPerformance() {
  const agents = await Agent.find({ role: 'agent' }).lean();
  const counts = await Order.aggregate([
    { $match: { agentId: { $ne: null } } },
    { $group: { _id: { agentId: '$agentId', status: '$status' }, count: { $sum: 1 } } },
  ]);
  const byAgent = new Map();
  for (const row of counts) {
    const key = String(row._id.agentId);
    if (!byAgent.has(key)) byAgent.set(key, {});
    byAgent.get(key)[row._id.status] = row.count;
  }
  return agents.map((a) => {
    const s = byAgent.get(String(a._id)) || {};
    const delivered = s.delivered || 0;
    const failed = (s.cancelled || 0) + (s.returned || 0);
    return {
      id: a._id,
      name: a.name,
      city: a.city,
      active: a.active,
      assigned: Object.values(s).reduce((x, y) => x + y, 0),
      delivered,
      cancelled: failed,
      deliveryRate: delivered + failed ? Math.round((delivered / (delivered + failed)) * 10000) / 100 : 0,
    };
  });
}

module.exports = { overview, funnel, topProducts, agentPerformance };
