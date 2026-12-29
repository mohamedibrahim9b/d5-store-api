/* Bot flow test: drives handleCommand with a stubbed Telegram API.
   Nothing leaves the machine — every reply is captured in `sent`. */
const test = require('node:test');
const assert = require('node:assert');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret';
process.env.TELEGRAM_BOT_TOKEN = 'test-token';

const sent = [];
const deleted = [];
const tgPath = require.resolve('../src/telegram/api');
require.cache[tgPath] = {
  id: tgPath,
  filename: tgPath,
  loaded: true,
  exports: {
    call: async () => ({}),
    sendMessage: async (chatId, text) => { sent.push({ chatId: String(chatId), text }); },
    answerCallback: async () => {},
    deleteMessage: async (chatId, messageId) => { deleted.push({ chatId: String(chatId), messageId }); },
    editMessage: async () => {},
    getUpdates: async () => [],
    setMyCommands: async () => {},
    token: () => 'test-token',
    adminChatId: () => '',
  },
};

const { startDb, stopDb, resetDb } = require('./helpers');

let bot;
let Agent;
let Order;
let Product;
let Setting;

const last = () => sent[sent.length - 1].text;
const clear = () => { sent.length = 0; deleted.length = 0; };

async function makeOrder({ number, city, status = 'confirmed', agentId = null }) {
  return Order.create({
    orderNumber: number,
    customer: { name: 'عميل', phone: '0551234567', city, address: 'شارع 1' },
    items: [{ sku: 'BG-FP-BLK', name: 'شنطة خصر سوداء', price: 199, qty: 1 }],
    subtotal: 199,
    discount: 0,
    shippingCost: 29,
    vat: 29.85,
    total: 257.85,
    payment: 'cod',
    status,
    agentId,
    timeline: [],
  });
}

test.before(async () => {
  await startDb();
  bot = require('../src/telegram/bot');
  Agent = require('../src/models/Agent');
  Order = require('../src/models/Order');
  Product = require('../src/models/Product');
  Setting = require('../src/models/Setting');
});

test.after(async () => { await stopDb(); });

test.beforeEach(async () => {
  await resetDb();
  clear();
  await Setting.create({ key: 'store', storeName: 'متجر D5', taxRate: 0.15, shipping: [], cities: ['الرياض', 'جدة'] });
  await Product.create({ sku: 'BG-FP-BLK', nameAr: 'شنطة خصر سوداء', price: 199, stock: 5, active: true });
});

async function makeAgent({ email, city, name = 'مندوب', chatId = null }) {
  const a = new Agent({ name, email, city, role: 'agent', active: true });
  await a.setPassword('123456agentN');
  if (chatId) a.telegramChatId = chatId;
  await a.save();
  return a;
}

test('/start asks for the email, then the password, then links and saves telegramChatId', async () => {
  await makeAgent({ email: 'agent1@d5store.sa', city: 'الرياض' });
  await bot.handleUpdate({ message: { chat: { id: 111 }, text: '/start' } });
  assert.match(last(), /اكتب إيميلك/);

  await bot.handleUpdate({ message: { chat: { id: 111 }, text: 'agent1@d5store.sa' } });
  assert.match(last(), /ابعت باسوورد حسابك/);
  assert.equal((await Agent.findOne({ email: 'agent1@d5store.sa' })).telegramChatId, undefined);

  await bot.handleUpdate({ message: { chat: { id: 111 }, message_id: 9001, text: '123456agentN' } });
  assert.equal(last(), 'تم الربط: مندوب');

  const agent = await Agent.findOne({ email: 'agent1@d5store.sa' });
  assert.equal(agent.telegramChatId, '111');
});

test('the password message is deleted before anything else and never echoed', async () => {
  await makeAgent({ email: 'agent1@d5store.sa', city: 'الرياض' });
  await bot.handleUpdate({ message: { chat: { id: 111 }, text: '/start' } });
  await bot.handleUpdate({ message: { chat: { id: 111 }, text: 'agent1@d5store.sa' } });
  await bot.handleUpdate({ message: { chat: { id: 111 }, message_id: 9002, text: '123456agentN' } });
  assert.equal(deleted.length, 1);
  assert.equal(deleted[0].messageId, 9002);
  assert.equal(deleted[0].chatId, '111');
  assert.doesNotMatch(sent.map((m) => m.text).join('\n'), /123456agent1/);
});

test('a wrong password is refused, the message is still deleted, and the link stays pending', async () => {
  await makeAgent({ email: 'agent1@d5store.sa', city: 'الرياض' });
  await bot.handleUpdate({ message: { chat: { id: 111 }, text: '/start' } });
  await bot.handleUpdate({ message: { chat: { id: 111 }, text: 'agent1@d5store.sa' } });
  await bot.handleUpdate({ message: { chat: { id: 111 }, message_id: 9003, text: 'wrong-pass' } });
  assert.equal(last(), 'الإيميل أو الباسوورد غلط. ابعت الباسوورد تاني.');
  assert.equal(deleted.length, 1);
  assert.equal((await Agent.findOne({ email: 'agent1@d5store.sa' })).telegramChatId, undefined);

  await bot.handleUpdate({ message: { chat: { id: 111 }, message_id: 9004, text: '123456agentN' } });
  assert.match(last(), /تم الربط/);
});

test('five wrong passwords block linking for 15 minutes', async () => {
  await makeAgent({ email: 'agent1@d5store.sa', city: 'الرياض' });
  await bot.handleUpdate({ message: { chat: { id: 111 }, text: '/start' } });
  await bot.handleUpdate({ message: { chat: { id: 111 }, text: 'agent1@d5store.sa' } });
  for (let i = 0; i < 5; i++) {
    await bot.handleUpdate({ message: { chat: { id: 111 }, message_id: 9100 + i, text: 'nope' + i } });
  }
  assert.match(last(), /محاولات كتير/);
  await bot.handleUpdate({ message: { chat: { id: 111 }, message_id: 9200, text: '123456agentN' } });
  assert.match(last(), /محاولات كتير/);
  assert.equal((await Agent.findOne({ email: 'agent1@d5store.sa' })).telegramChatId, undefined);
});

test('an unknown email never links, whatever password is sent', async () => {
  await bot.handleUpdate({ message: { chat: { id: 222 }, text: '/start' } });
  await bot.handleUpdate({ message: { chat: { id: 222 }, text: 'nobody@d5store.sa' } });
  assert.match(last(), /ابعت باسوورد حسابك/);
  await bot.handleUpdate({ message: { chat: { id: 222 }, message_id: 9301, text: 'anything' } });
  assert.equal(last(), 'الإيميل أو الباسوورد غلط. ابعت الباسوورد تاني.');
});

test('an email already linked to another chat cannot be taken over even with the right password', async () => {
  await makeAgent({ email: 'agent2@d5store.sa', city: 'الرياض', chatId: '333' });
  await bot.handleUpdate({ message: { chat: { id: 444 }, text: '/start' } });
  await bot.handleUpdate({ message: { chat: { id: 444 }, text: 'agent2@d5store.sa' } });
  await bot.handleUpdate({ message: { chat: { id: 444 }, message_id: 9401, text: '123456agentN' } });
  assert.equal(last(), 'الإيميل ده مربوط بشات تاني. كلّم الأدمن.');
  const agent = await Agent.findOne({ email: 'agent2@d5store.sa' });
  assert.equal(agent.telegramChatId, '333');
});

test('/orders shows only confirmed unclaimed orders in the agent city', async () => {
  const riyadh = await makeAgent({ email: 'agent1@d5store.sa', city: 'الرياض', chatId: '111' });
  await makeOrder({ number: 'D5-200001', city: 'الرياض' });
  await makeOrder({ number: 'D5-200002', city: 'جدة' });            // other city
  await makeOrder({ number: 'D5-200003', city: 'الرياض', status: 'awaiting_confirm' }); // not confirmed
  await makeOrder({ number: 'D5-200004', city: 'الرياض', status: 'assigned', agentId: riyadh._id }); // already taken

  await bot.handleCommand({ chat: { id: 111 }, text: '/orders' });
  const texts = sent.map((m) => m.text).join('\n');
  assert.match(texts, /D5-200001/);
  assert.doesNotMatch(texts, /D5-200002/);
  assert.doesNotMatch(texts, /D5-200003/);
  assert.doesNotMatch(texts, /D5-200004/);
});

test('/mine lists the agent own open orders only', async () => {
  const riyadh = await makeAgent({ email: 'agent1@d5store.sa', city: 'الرياض', chatId: '111' });
  await makeOrder({ number: 'D5-200010', city: 'الرياض', status: 'assigned', agentId: riyadh._id });
  await makeOrder({ number: 'D5-200011', city: 'الرياض', status: 'confirmed' }); // not his
  await bot.handleCommand({ chat: { id: 111 }, text: '/mine' });
  const texts = sent.map((m) => m.text).join('\n');
  assert.match(texts, /D5-200010/);
  assert.doesNotMatch(texts, /D5-200011/);
});

test('/done delivers, /fail returns, and other agents orders are refused', async () => {
  const riyadh = await makeAgent({ email: 'agent1@d5store.sa', city: 'الرياض', chatId: '111' });
  const other = await makeAgent({ email: 'agent9@d5store.sa', city: 'جدة', chatId: '999' });
  await makeOrder({ number: 'D5-200020', city: 'الرياض', status: 'assigned', agentId: riyadh._id });
  await makeOrder({ number: 'D5-200021', city: 'الرياض', status: 'assigned', agentId: riyadh._id });
  await makeOrder({ number: 'D5-200022', city: 'جدة', status: 'assigned', agentId: other._id });

  await bot.handleCommand({ chat: { id: 111 }, text: '/done D5-200020' });
  assert.equal(last(), 'تم التسليم: D5-200020');
  assert.equal((await Order.findOne({ orderNumber: 'D5-200020' })).status, 'delivered');

  await bot.handleCommand({ chat: { id: 111 }, text: '/fail D5-200021 العميل رفض' });
  assert.match(last(), /^مرتجع: D5-200021/);
  assert.equal((await Order.findOne({ orderNumber: 'D5-200021' })).status, 'returned');

  await bot.handleCommand({ chat: { id: 111 }, text: '/done D5-200022' });
  assert.equal(last(), 'مفيش أوردر بالرقم ده معاك.');
  assert.equal((await Order.findOne({ orderNumber: 'D5-200022' })).status, 'assigned');
});

test('/id returns the chat id and unknown commands show the short list', async () => {
  await makeAgent({ email: 'agent1@d5store.sa', city: 'الرياض', chatId: '111' });
  await bot.handleCommand({ chat: { id: 111 }, text: '/id' });
  assert.match(last(), /111/);
  await bot.handleCommand({ chat: { id: 111 }, text: '/whatever' });
  assert.equal(last(), '/orders — أوردرات مدينتي\n/mine — اللي معايا\n/done — تسليم\n/fail — مرتجع\n/login — دخول\n/logout — خروج');
});

test('an agent with no city sees no orders at all', async () => {
  await makeAgent({ email: 'agent3@d5store.sa', city: '', chatId: '555' });
  await makeOrder({ number: 'D5-200030', city: 'الرياض' });
  await bot.handleCommand({ chat: { id: 555 }, text: '/orders' });
  assert.equal(last(), 'مفيش مدينة على حسابك، كلّم الأدمن.');
  assert.doesNotMatch(sent.map((m) => m.text).join('\n'), /D5-200030/);
});

test('a chat that never linked is asked for /start', async () => {
  await bot.handleCommand({ chat: { id: 777 }, text: '/orders' });
  assert.equal(last(), 'ابعت /login الأول.');
});

test('an agent cannot claim an order from another city', async () => {
  const orderService = require('../src/services/orderService');
  const riyadh = await makeAgent({ email: 'agent1@d5store.sa', city: 'الرياض', chatId: '111' });
  const jeddah = await makeOrder({ number: 'D5-200040', city: 'جدة' });
  await assert.rejects(
    () => orderService.claimOrder(jeddah._id, riyadh, { by: 'telegram' }),
    (err) => err.code === 'OTHER_CITY'
  );
  assert.equal((await Order.findById(jeddah._id)).agentId, null);
});

test('/done alone closes the single open order', async () => {
  const riyadh = await makeAgent({ email: 'agent1@d5store.sa', city: 'الرياض', chatId: '111' });
  await makeOrder({ number: 'D5-300001', city: 'الرياض', status: 'assigned', agentId: riyadh._id });
  await bot.handleCommand({ chat: { id: 111 }, text: '/done' });
  assert.equal(last(), 'تم التسليم: D5-300001');
  assert.equal((await Order.findOne({ orderNumber: 'D5-300001' })).status, 'delivered');
});

test('/done alone with several open orders lists them and changes nothing', async () => {
  const riyadh = await makeAgent({ email: 'agent1@d5store.sa', city: 'الرياض', chatId: '111' });
  await makeOrder({ number: 'D5-300010', city: 'الرياض', status: 'assigned', agentId: riyadh._id });
  await makeOrder({ number: 'D5-300011', city: 'الرياض', status: 'assigned', agentId: riyadh._id });
  await bot.handleCommand({ chat: { id: 111 }, text: '/done' });
  assert.match(last(), /معاك 2 أوردر/);
  assert.match(last(), /D5-300010/);
  assert.match(last(), /D5-300011/);
  assert.equal((await Order.findOne({ orderNumber: 'D5-300010' })).status, 'assigned');
  assert.equal((await Order.findOne({ orderNumber: 'D5-300011' })).status, 'assigned');
});

test('/done alone with no open order says so', async () => {
  await makeAgent({ email: 'agent1@d5store.sa', city: 'الرياض', chatId: '111' });
  await bot.handleCommand({ chat: { id: 111 }, text: '/done' });
  assert.equal(last(), 'مفيش أوردر مفتوح معاك.');
});

test('/fail alone returns the single open order', async () => {
  const riyadh = await makeAgent({ email: 'agent1@d5store.sa', city: 'الرياض', chatId: '111' });
  await makeOrder({ number: 'D5-300020', city: 'الرياض', status: 'assigned', agentId: riyadh._id });
  await bot.handleCommand({ chat: { id: 111 }, text: '/fail' });
  assert.equal(last(), 'مرتجع: D5-300020');
  assert.equal((await Order.findOne({ orderNumber: 'D5-300020' })).status, 'returned');
});


test('/login asks for the email and password like /start', async () => {
  await makeAgent({ email: 'agent1@d5store.sa', city: 'الرياض' });
  await bot.handleUpdate({ message: { chat: { id: 121 }, text: '/login' } });
  assert.match(last(), /اكتب إيميلك/);
  await bot.handleUpdate({ message: { chat: { id: 121 }, text: 'agent1@d5store.sa' } });
  assert.match(last(), /ابعت باسوورد حسابك/);
  await bot.handleUpdate({ message: { chat: { id: 121 }, message_id: 9501, text: '123456agentN' } });
  assert.equal(last(), 'تم الربط: مندوب');
  assert.equal((await Agent.findOne({ email: 'agent1@d5store.sa' })).telegramChatId, '121');
});

test('/logout unlinks the chat and later commands ask for /login', async () => {
  await makeAgent({ email: 'agent1@d5store.sa', city: 'الرياض', chatId: '111' });
  await bot.handleCommand({ chat: { id: 111 }, text: '/logout' });
  assert.equal(last(), 'تم الخروج');
  assert.equal((await Agent.findOne({ email: 'agent1@d5store.sa' })).telegramChatId, null);
  await bot.handleCommand({ chat: { id: 111 }, text: '/orders' });
  assert.equal(last(), 'ابعت /login الأول.');
  await bot.handleCommand({ chat: { id: 111 }, text: '/login' });
  assert.match(last(), /اكتب إيميلك/);
});

test('/login while already linked offers to switch accounts', async () => {
  await makeAgent({ email: 'agent1@d5store.sa', city: 'الرياض', chatId: '111' });
  await bot.handleCommand({ chat: { id: 111 }, text: '/login' });
  assert.match(last(), /انت مربوط حالياً بـ: agent1@d5store\.sa/);
  assert.match(last(), /اكتب إيميلك/);
});

test('/logout when not linked says so', async () => {
  await bot.handleCommand({ chat: { id: 131 }, text: '/logout' });
  assert.equal(last(), 'ابعت /login الأول.');
});

test('/id answers before login so the owner can read his chat id', async () => {
  await bot.handleCommand({ chat: { id: 222 }, text: '/id' });
  assert.equal(last(), 'شاتك: <code>222</code>');
});

test('an admin who logs into the bot gets new-order notifications even with no env chat id', async () => {
  const admin = new Agent({ name: 'صاحب المتجر', email: 'owner@d5.test', role: 'admin', active: true });
  await admin.setPassword('owner-pass-123');
  await admin.save();
  await bot.handleUpdate({ message: { chat: { id: 333 }, text: '/login' } });
  await bot.handleUpdate({ message: { chat: { id: 333 }, text: 'owner@d5.test' } });
  await bot.handleUpdate({ message: { chat: { id: 333 }, message_id: 9101, text: 'owner-pass-123' } });
  assert.match(last(), /تم الربط/);
  assert.equal((await Agent.findOne({ email: 'owner@d5.test' })).telegramChatId, '333');

  clear();
  const order = await makeOrder({ number: 'D5-100901', city: 'الرياض' });
  await bot.notifyAdminNewOrder(order);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].chatId, '333');
  assert.match(sent[0].text, /أوردر جديد/);
  assert.match(sent[0].text, /D5-100901/);
});

test('cancelling an order tells the agent who had it', async () => {
  const orderService = require('../src/services/orderService');
  const agent = await makeAgent({ email: 'agent1@d5store.sa', city: 'الرياض', chatId: '111' });
  const order = await makeOrder({ number: 'D5-100902', city: 'الرياض', agentId: agent._id });
  await orderService.changeStatus(order._id, 'cancelled', { by: 'admin', reason: 'العميل غيّر رأيه' });
  await new Promise((r) => setTimeout(r, 120)); /* الإشعار بيتبعت بعد الرد مش جواه */
  const notice = sent.find((m) => /الطلب اتلغى/.test(m.text));
  assert.ok(notice, 'the agent should be told the order was cancelled');
  assert.equal(notice.chatId, '111');
  assert.match(notice.text, /D5-100902/);
  assert.match(notice.text, /العميل غيّر رأيه/);
});

test('one chat belongs to one account: an admin login takes it from the agent', async () => {
  await makeAgent({ email: 'agent1@d5store.sa', city: 'الرياض', chatId: '444' });
  const admin = new Agent({ name: 'صاحب المتجر', email: 'owner@d5.test', role: 'admin', active: true });
  await admin.setPassword('owner-pass-123');
  await admin.save();

  await bot.handleUpdate({ message: { chat: { id: 444 }, text: '/login' } });
  await bot.handleUpdate({ message: { chat: { id: 444 }, text: 'owner@d5.test' } });
  await bot.handleUpdate({ message: { chat: { id: 444 }, message_id: 9201, text: 'owner-pass-123' } });

  assert.equal((await Agent.findOne({ email: 'owner@d5.test' })).telegramChatId, '444');
  assert.equal((await Agent.findOne({ email: 'agent1@d5store.sa' })).telegramChatId, null, 'the agent must lose the chat');

  /* agent-only commands now answer as an admin, not "login first" */
  await bot.handleCommand({ chat: { id: 444 }, text: '/orders' });
  assert.match(last(), /انت داخل كأدمن/);
});

test('claiming a cancelled order says it was cancelled, not taken by someone else', async () => {
  const orderService = require('../src/services/orderService');
  const agent = await makeAgent({ email: 'agent1@d5store.sa', city: 'الرياض' });
  const order = await makeOrder({ number: 'D5-100903', city: 'الرياض', status: 'cancelled' });
  await assert.rejects(
    () => orderService.claimOrder(order._id, agent, { by: 'telegram' }),
    (err) => err.code === 'ORDER_CANCELLED'
  );
});
