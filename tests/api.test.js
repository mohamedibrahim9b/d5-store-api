const test = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
const { startDb, stopDb, resetDb } = require('./helpers');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret';
process.env.TZ = 'Asia/Riyadh';
process.env.RATE_ORDERS_MAX = '1000';
process.env.RATE_EVENTS_MAX = '5000';
process.env.RATE_LOGIN_MAX = '1000';

let app;
let Product;
let Order;
let Agent;
let Setting;

test.before(async () => {
  await startDb();
  app = require('../src/app');
  Product = require('../src/models/Product');
  Order = require('../src/models/Order');
  Agent = require('../src/models/Agent');
  Setting = require('../src/models/Setting');
});

test.after(async () => {
  await stopDb();
});

test.beforeEach(async () => {
  await resetDb();
  await Setting.create({
    key: 'store',
    storeName: 'متجر D5',
    taxRate: 0.15,
    shipping: [
      { id: 'standard', name: 'توصيل عادي', price: 29, active: true },
      { id: 'express', name: 'توصيل سريع', price: 49, active: true },
      { id: 'pickup', name: 'استلام', price: 0, active: true },
    ],
    discounts: { WELCOME10: 0.1 },
    cities: ['الرياض', 'جدة'],
  });
  await Product.create([
    { sku: 'SH-BH-BLK', nameAr: 'حذاء كعب عالٍ أسود', price: 449, stock: 14, active: true },
    { sku: 'BG-HB-BLK', nameAr: 'شنطة جلد سوداء', price: 899, stock: 7, active: true },
    { sku: 'BT-CW-TAN', nameAr: 'بوت كاوبوي', price: 699, stock: 1, active: true },
  ]);
});

const goodCustomer = { name: 'محمد أحمد', phone: '0551234567', city: 'الرياض', district: 'العليا', address: 'شارع التحلية 12' };

async function makeAdmin() {
  const admin = new Agent({ name: 'Admin', email: 'admin@d5.test', role: 'admin' });
  await admin.setPassword('admin-pass-123');
  await admin.save();
  const res = await request(app).post('/api/auth/login').send({ email: 'admin@d5.test', password: 'admin-pass-123' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return { admin, token: res.body.token };
}

test('health endpoint answers', async () => {
  const res = await request(app).get('/api/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
});

test('products list only exposes active products with availability', async () => {
  await Product.create({ sku: 'OLD-1', nameAr: 'قديم', price: 100, stock: 3, active: false });
  const res = await request(app).get('/api/products');
  assert.equal(res.status, 200);
  assert.equal(res.body.count, 3);
  const first = res.body.products[0];
  assert.ok(first.available === first.stock);
  assert.equal(first.reserved, undefined);
});

test('order is priced on the server and ignores client prices', async () => {
  const res = await request(app)
    .post('/api/orders')
    .send({
      customer: goodCustomer,
      items: [{ sku: 'SH-BH-BLK', qty: 2, price: 1, size: '42', color: 'أسود' }],
      shippingMethod: 'standard',
    });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const o = res.body.order;
  assert.match(o.orderNumber, /^D5-\d{6}$/);
  assert.equal(o.items[0].price, 449);
  assert.equal(o.subtotal, 898);
  assert.equal(o.shippingCost, 29);
  assert.equal(o.vat, 134.7);
  assert.equal(o.total, 1061.7);
  assert.equal(o.status, 'awaiting_confirm');

  const p = await Product.findOne({ sku: 'SH-BH-BLK' });
  assert.equal(p.reserved, 2);
});

test('coupon discount and free shipping method are applied server side', async () => {
  const res = await request(app)
    .post('/api/orders')
    .send({
      customer: goodCustomer,
      items: [{ sku: 'BG-HB-BLK', qty: 1 }],
      couponCode: 'welcome10',
      shippingMethod: 'pickup',
    });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const o = res.body.order;
  assert.equal(o.subtotal, 899);
  assert.equal(o.discount, 89.9);
  assert.equal(o.shippingCost, 0);
  assert.equal(o.vat, 121.37);
  assert.equal(o.total, 930.47);
});

test('out of stock order is rejected and reserves nothing', async () => {
  const res = await request(app)
    .post('/api/orders')
    .send({ customer: goodCustomer, items: [{ sku: 'BT-CW-TAN', qty: 2 }] });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'OUT_OF_STOCK');
  const p = await Product.findOne({ sku: 'BT-CW-TAN' });
  assert.equal(p.reserved, 0);
});

test('partial stock failure rolls back earlier reservations', async () => {
  const res = await request(app)
    .post('/api/orders')
    .send({
      customer: goodCustomer,
      items: [
        { sku: 'SH-BH-BLK', qty: 2 },
        { sku: 'BT-CW-TAN', qty: 5 },
      ],
    });
  assert.equal(res.status, 409);
  const p = await Product.findOne({ sku: 'SH-BH-BLK' });
  assert.equal(p.reserved, 0);
  assert.equal(await Order.countDocuments(), 0);
});

test('bad saudi phone is rejected', async () => {
  const res = await request(app)
    .post('/api/orders')
    .send({ customer: { ...goodCustomer, phone: '12345' }, items: [{ sku: 'SH-BH-BLK', qty: 1 }] });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'INVALID_CUSTOMER');
  assert.ok(res.body.error.details.phone);
});

test('same idempotency key creates one order only', async () => {
  const payload = { customer: goodCustomer, items: [{ sku: 'SH-BH-BLK', qty: 1 }], idempotencyKey: 'abc-123' };
  const first = await request(app).post('/api/orders').send(payload);
  const second = await request(app).post('/api/orders').send(payload);
  assert.equal(first.status, 201);
  assert.equal(second.status, 200);
  assert.equal(second.body.duplicate, true);
  assert.equal(await Order.countDocuments(), 1);
  const p = await Product.findOne({ sku: 'SH-BH-BLK' });
  assert.equal(p.reserved, 1);
});

test('cancel releases stock, deliver settles it', async () => {
  const { token } = await makeAdmin();
  const created = await request(app)
    .post('/api/orders')
    .send({ customer: goodCustomer, items: [{ sku: 'SH-BH-BLK', qty: 2 }] });
  const id = created.body.order.id || (await Order.findOne({}))._id;

  const confirmed = await request(app)
    .patch(`/api/admin/orders/${id}/status`)
    .set('Authorization', 'Bearer ' + token)
    .send({ status: 'confirmed' });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));

  const cancelled = await request(app)
    .patch(`/api/admin/orders/${id}/status`)
    .set('Authorization', 'Bearer ' + token)
    .send({ status: 'cancelled', reason: 'العميل غيّر رأيه' });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  let p = await Product.findOne({ sku: 'SH-BH-BLK' });
  assert.equal(p.reserved, 0);
  assert.equal(p.stock, 14);

  const order2 = await request(app)
    .post('/api/orders')
    .send({ customer: goodCustomer, items: [{ sku: 'SH-BH-BLK', qty: 3 }] });
  const id2 = (await Order.findOne({ orderNumber: order2.body.order.orderNumber }))._id;
  await request(app).patch(`/api/admin/orders/${id2}/status`).set('Authorization', 'Bearer ' + token).send({ status: 'confirmed' });
  await request(app).patch(`/api/admin/orders/${id2}/status`).set('Authorization', 'Bearer ' + token).send({ status: 'assigned', agentId: null }).catch(() => {});
  const assigned = await request(app).patch(`/api/admin/orders/${id2}/status`).set('Authorization', 'Bearer ' + token).send({ status: 'out_for_delivery' });
  assert.equal(assigned.status, 200, JSON.stringify(assigned.body));
  const delivered = await request(app).patch(`/api/admin/orders/${id2}/status`).set('Authorization', 'Bearer ' + token).send({ status: 'delivered' });
  assert.equal(delivered.status, 200, JSON.stringify(delivered.body));
  p = await Product.findOne({ sku: 'SH-BH-BLK' });
  assert.equal(p.stock, 11);
  assert.equal(p.reserved, 0);
});

test('return after delivery puts the pieces back in stock', async () => {
  const { token } = await makeAdmin();
  const created = await request(app)
    .post('/api/orders')
    .send({ customer: goodCustomer, items: [{ sku: 'SH-BH-BLK', qty: 2 }] });
  const id = (await Order.findOne({ orderNumber: created.body.order.orderNumber }))._id;
  const setStatus = (status, body = {}) =>
    request(app)
      .patch(`/api/admin/orders/${id}/status`)
      .set('Authorization', 'Bearer ' + token)
      .send({ status, ...body });

  assert.equal((await setStatus('confirmed')).status, 200);
  assert.equal((await setStatus('assigned', { agentId: null })).status, 200);
  assert.equal((await setStatus('out_for_delivery')).status, 200);
  assert.equal((await setStatus('delivered')).status, 200);
  let p = await Product.findOne({ sku: 'SH-BH-BLK' });
  assert.equal(p.stock, 12, 'delivery takes the pieces out of stock');
  assert.equal(p.reserved, 0);

  const returned = await setStatus('returned', { reason: 'العميل رجّع المقاس' });
  assert.equal(returned.status, 200, JSON.stringify(returned.body));
  p = await Product.findOne({ sku: 'SH-BH-BLK' });
  assert.equal(p.stock, 14, 'a return after delivery brings the pieces back');
  assert.equal(p.reserved, 0);

  /* the same order cannot be returned twice: no second stock bump */
  const again = await setStatus('returned', { reason: 'مكرر' });
  assert.equal(again.status, 409);
  assert.equal(again.body.error.code, 'BAD_TRANSITION');
  p = await Product.findOne({ sku: 'SH-BH-BLK' });
  assert.equal(p.stock, 14, 'a repeated return never counts twice');
});

test('return before delivery releases the reservation only', async () => {
  const { token } = await makeAdmin();
  const created = await request(app)
    .post('/api/orders')
    .send({ customer: goodCustomer, items: [{ sku: 'SH-BH-BLK', qty: 3 }] });
  const id = (await Order.findOne({ orderNumber: created.body.order.orderNumber }))._id;
  const setStatus = (status, body = {}) =>
    request(app)
      .patch(`/api/admin/orders/${id}/status`)
      .set('Authorization', 'Bearer ' + token)
      .send({ status, ...body });

  assert.equal((await setStatus('confirmed')).status, 200);
  assert.equal((await setStatus('assigned', { agentId: null })).status, 200);
  assert.equal((await setStatus('out_for_delivery')).status, 200);
  const returned = await setStatus('returned', { reason: 'العميل رفض الاستلام' });
  assert.equal(returned.status, 200, JSON.stringify(returned.body));
  const p = await Product.findOne({ sku: 'SH-BH-BLK' });
  assert.equal(p.stock, 14, 'nothing was taken out, so nothing comes back');
  assert.equal(p.reserved, 0, 'the reservation is released');
});

test('invalid transition is refused', async () => {
  const { token } = await makeAdmin();
  const created = await request(app)
    .post('/api/orders')
    .send({ customer: goodCustomer, items: [{ sku: 'SH-BH-BLK', qty: 1 }] });
  const id = (await Order.findOne({ orderNumber: created.body.order.orderNumber }))._id;
  const res = await request(app)
    .patch(`/api/admin/orders/${id}/status`)
    .set('Authorization', 'Bearer ' + token)
    .send({ status: 'delivered' });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'BAD_TRANSITION');
});

test('two agents cannot claim the same order', async () => {
  const { token: adminToken } = await makeAdmin();
  const a1 = new Agent({ name: 'مندوب ١', email: 'a1@d5.test', role: 'agent', city: 'الرياض' });
  await a1.setPassword('agent-pass-123');
  await a1.save();
  const a2 = new Agent({ name: 'مندوب ٢', email: 'a2@d5.test', role: 'agent', city: 'الرياض' });
  await a2.setPassword('agent-pass-123');
  await a2.save();

  const created = await request(app)
    .post('/api/orders')
    .send({ customer: goodCustomer, items: [{ sku: 'SH-BH-BLK', qty: 1 }] });
  const id = (await Order.findOne({ orderNumber: created.body.order.orderNumber }))._id;
  await request(app).patch(`/api/admin/orders/${id}/status`).set('Authorization', 'Bearer ' + adminToken).send({ status: 'confirmed' });

  const login1 = await request(app).post('/api/auth/login').send({ email: 'a1@d5.test', password: 'agent-pass-123' });
  const login2 = await request(app).post('/api/auth/login').send({ email: 'a2@d5.test', password: 'agent-pass-123' });

  const [r1, r2] = await Promise.all([
    request(app).post(`/api/agent/orders/${id}/claim`).set('Authorization', 'Bearer ' + login1.body.token),
    request(app).post(`/api/agent/orders/${id}/claim`).set('Authorization', 'Bearer ' + login2.body.token),
  ]);
  const okCount = [r1, r2].filter((r) => r.status === 200).length;
  assert.equal(okCount, 1, JSON.stringify([r1.body, r2.body]));
  const order = await Order.findById(id);
  assert.ok(order.agentId);
  assert.equal(order.status, 'assigned');
});

test('agent only sees orders for his own city', async () => {
  const { token: adminToken } = await makeAdmin();
  const riyadh = new Agent({ name: 'رياض', email: 'r@d5.test', role: 'agent', city: 'الرياض' });
  await riyadh.setPassword('agent-pass-123');
  await riyadh.save();

  const c1 = await request(app).post('/api/orders').send({ customer: goodCustomer, items: [{ sku: 'SH-BH-BLK', qty: 1 }] });
  const c2 = await request(app)
    .post('/api/orders')
    .send({ customer: { ...goodCustomer, city: 'جدة' }, items: [{ sku: 'BG-HB-BLK', qty: 1 }] });
  for (const c of [c1, c2]) {
    const id = (await Order.findOne({ orderNumber: c.body.order.orderNumber }))._id;
    await request(app).patch(`/api/admin/orders/${id}/status`).set('Authorization', 'Bearer ' + adminToken).send({ status: 'confirmed' });
  }
  const login = await request(app).post('/api/auth/login').send({ email: 'r@d5.test', password: 'agent-pass-123' });
  const res = await request(app).get('/api/agent/orders/available').set('Authorization', 'Bearer ' + login.body.token);
  assert.equal(res.status, 200);
  assert.equal(res.body.count, 1);
  assert.equal(res.body.orders[0].customer.city, 'الرياض');
});

test('tracking needs order number and matching phone', async () => {
  const created = await request(app)
    .post('/api/orders')
    .send({ customer: goodCustomer, items: [{ sku: 'SH-BH-BLK', qty: 1 }] });
  const num = created.body.order.orderNumber;
  const ok = await request(app).get(`/api/orders/track?orderNumber=${num}&phone=0551234567`);
  assert.equal(ok.status, 200);
  const bad = await request(app).get(`/api/orders/track?orderNumber=${num}&phone=0559999999`);
  assert.equal(bad.status, 404);
});

test('events are stored and funnel counts sessions without orders', async () => {
  const res = await request(app)
    .post('/api/events')
    .send({
      sessionId: 'sess-1',
      events: [
        { type: 'page_view' },
        { type: 'product_view', sku: 'SH-BH-BLK' },
        { type: 'add_to_cart', sku: 'SH-BH-BLK' },
      ],
    });
  assert.equal(res.status, 202);
  assert.equal(res.body.accepted, 3);

  const created = await request(app)
    .post('/api/orders')
    .send({ customer: goodCustomer, items: [{ sku: 'SH-BH-BLK', qty: 1 }], sessionId: 'sess-2' });

  const { token } = await makeAdmin();
  const funnel = await request(app).get('/api/admin/stats/funnel').set('Authorization', 'Bearer ' + token);
  assert.equal(funnel.status, 200);
  assert.equal(funnel.body.ordered, 1);
  assert.equal(funnel.body.cartNoOrder, 1);
  assert.equal(funnel.body.checkoutNoOrder, 0);

  const overview = await request(app).get('/api/admin/stats/overview').set('Authorization', 'Bearer ' + token);
  assert.equal(overview.status, 200);
  assert.equal(overview.body.totalOrders, 1);
  assert.equal(overview.body.statusCounts.awaiting_confirm, 1);
});

test('admin endpoints reject anonymous and agent tokens', async () => {
  assert.equal((await request(app).get('/api/admin/orders')).status, 401);
  const agent = new Agent({ name: 'x', email: 'x@d5.test', role: 'agent' });
  await agent.setPassword('agent-pass-123');
  await agent.save();
  const login = await request(app).post('/api/auth/login').send({ email: 'x@d5.test', password: 'agent-pass-123' });
  const res = await request(app).get('/api/admin/orders').set('Authorization', 'Bearer ' + login.body.token);
  assert.equal(res.status, 403);
});

test('a one-character address like "0" is accepted', async () => {
  const res = await request(app)
    .post('/api/orders')
    .send({
      customer: { ...goodCustomer, name: 'م', address: '0' },
      items: [{ sku: 'SH-BH-BLK', qty: 1 }],
    });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const order = await Order.findOne({ orderNumber: res.body.order.orderNumber });
  assert.equal(order.customer.address, '0');
});

test('phone accepts 05, +9665, 9665 and spaces', async () => {
  for (const [input, expected] of [
    ['0551234567', '0551234567'],
    ['+966 55 123 4567', '0551234567'],
    ['966551234567', '0551234567'],
    ['05 5123 4567', '0551234567'],
  ]) {
    const res = await request(app)
      .post('/api/orders')
      .send({ customer: { ...goodCustomer, phone: input }, items: [{ sku: 'SH-BH-BLK', qty: 1 }] });
    assert.equal(res.status, 201, input + ' -> ' + JSON.stringify(res.body));
    const order = await Order.findOne({ orderNumber: res.body.order.orderNumber });
    assert.equal(order.customer.phone, expected);
  }
});

test('only truly empty required boxes are rejected', async () => {
  const res = await request(app)
    .post('/api/orders')
    .send({
      customer: { name: 'عميل', phone: '0551234567', city: 'الرياض', address: '   ' },
      items: [{ sku: 'SH-BH-BLK', qty: 1 }],
    });
  assert.equal(res.status, 400);
  assert.ok(res.body.error.details.address);
  assert.equal(res.body.error.details.name, undefined);
});

test('a customer sees his own orders by phone and nothing else', async () => {
  const mk = (phone, name) =>
    request(app).post('/api/orders').send({ customer: { ...goodCustomer, phone, name }, items: [{ sku: 'SH-BH-BLK', qty: 1 }] });

  await mk('0551234567', 'أ');
  await mk('+966 55 123 4567', 'أ');
  await mk('0559876543', 'ب');

  const mine = await request(app).get('/api/orders/mine?phone=0551234567');
  assert.equal(mine.status, 200);
  assert.equal(mine.body.count, 2);
  assert.equal(mine.body.orders[0].customer, undefined);
  assert.ok(mine.body.orders[0].statusAr);

  const other = await request(app).get('/api/orders/mine?phone=0559876543');
  assert.equal(other.body.count, 1);
  assert.notEqual(other.body.orders[0].orderNumber, mine.body.orders[0].orderNumber);

  const bad = await request(app).get('/api/orders/mine?phone=123');
  assert.equal(bad.status, 400);
});

test('an agent without a city sees no available orders', async () => {
  const a = new Agent({ name: 'بدون مدينة', email: 'nocity@d5.test', role: 'agent', city: '' });
  await a.setPassword('agent-pass-123');
  await a.save();
  await request(app).post('/api/orders').send({ customer: goodCustomer, items: [{ sku: 'SH-BH-BLK', qty: 1 }] });
  const login = await request(app).post('/api/auth/login').send({ email: 'nocity@d5.test', password: 'agent-pass-123' });
  const res = await request(app).get('/api/agent/orders/available').set('Authorization', 'Bearer ' + login.body.token);
  assert.equal(res.status, 200);
  assert.equal(res.body.count, 0);
});

test('six wrong passwords lock the account for a while', async () => {
  await makeAdmin();
  const attempt = () =>
    request(app).post('/api/auth/login').send({ email: 'admin@d5.test', password: 'wrong-password' });

  for (let i = 0; i < 5; i++) {
    const r = await attempt();
    assert.equal(r.status, 401);
  }
  const blocked = await attempt();
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.error.code, 'TOO_MANY_ATTEMPTS');

  const right = await request(app).post('/api/auth/login').send({ email: 'admin@d5.test', password: 'admin-pass-123' });
  assert.equal(right.status, 429);
});

test('quote endpoint prices the cart on the server (tax, shipping, coupon)', async () => {
  const res = await request(app)
    .post('/api/orders/quote')
    .send({ items: [{ sku: 'SH-BH-BLK', qty: 1 }], couponCode: 'WELCOME10', shippingMethod: 'express' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const t = res.body.totals;
  assert.equal(t.subtotal, 449);
  assert.equal(t.discount, 44.9);
  assert.equal(t.shippingCost, 49);
  assert.equal(t.vat, 60.62);
  assert.equal(t.total, 513.72);
  assert.equal(res.body.items[0].price, 449);
});

test('quote rejects an empty cart and unknown products', async () => {
  const empty = await request(app).post('/api/orders/quote').send({ items: [] });
  assert.equal(empty.status, 400);
  assert.equal(empty.body.error.code, 'EMPTY_CART');
  const unknown = await request(app).post('/api/orders/quote').send({ items: [{ sku: 'NOPE', qty: 1 }] });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.error.code, 'UNKNOWN_PRODUCT');
});

test('admin can add a product with a GLB model and a hall slot', async () => {
  /* admin مستقل: اختبار القفل اللي فوق بيقفل admin@d5.test من نفس الـIP */
  const admin2 = new Agent({ name: 'Admin2', email: 'admin2@d5.test', role: 'admin' });
  await admin2.setPassword('admin-pass-123');
  await admin2.save();
  const login2 = await request(app).post('/api/auth/login').send({ email: 'admin2@d5.test', password: 'admin-pass-123' });
  assert.equal(login2.status, 200, JSON.stringify(login2.body));
  const token = login2.body.token;
  const created = await request(app)
    .post('/api/admin/products')
    .set('Authorization', 'Bearer ' + token)
    .send({ sku: 'SH-NEW-01', nameAr: 'حذاء جديد', price: 399, stock: 5, glbPath: 'assets/products/shelf/new-shelf.glb', slot: 7 });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.product.slot, 7);
  assert.equal(created.body.product.glbPath, 'assets/products/shelf/new-shelf.glb');

  const publicList = await request(app).get('/api/products');
  const found = publicList.body.products.find((p) => p.sku === 'SH-NEW-01');
  assert.ok(found, 'new product is public');
  assert.equal(found.slot, 7);

  const dup = await request(app)
    .post('/api/admin/products')
    .set('Authorization', 'Bearer ' + token)
    .send({ sku: 'SH-NEW-01', nameAr: 'مكرر', price: 1 });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error.code, 'SKU_TAKEN');

  const badSlot = await request(app)
    .post('/api/admin/products')
    .set('Authorization', 'Bearer ' + token)
    .send({ sku: 'SH-NEW-02', nameAr: 'سلوت غلط', price: 1, slot: 500 });
  assert.equal(badSlot.status, 400);
  assert.equal(badSlot.body.error.code, 'BAD_SLOT');
});
