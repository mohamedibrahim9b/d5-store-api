/* Bot flow test: drives handleCommand with a stubbed Telegram API.
   Nothing leaves the machine — every reply is captured in `sent`. */
const test = require('node:test');
const assert = require('node:assert');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret';
process.env.TELEGRAM_BOT_TOKEN = 'test-token';

const sent = [];
const tgPath = require.resolve('../src/telegram/api');
require.cache[tgPath] = {
  id: tgPath,
  filename: tgPath,
  loaded: true,
  exports: {
    call: async () => ({}),
    sendMessage: async (chatId, text) => { sent.push({ chatId: String(chatId), text }); },
    answerCallback: async () => {},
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
const clear = () => { sent.length = 0; };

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

test('/start then email links the chat and saves telegramChatId', async () => {
  await makeAgent({ email: 'agent1@d5store.sa', city: 'الرياض' });
  await bot.handleUpdate({ message: { chat: { id: 111 }, text: '/start' } });
  assert.match(last(), /اكتب إيميلك/);

  await bot.handleUpdate({ message: { chat: { id: 111 }, text: 'agent1@d5store.sa' } });
  assert.match(last(), /تم الربط: مندوب — الرياض/);
  assert.match(last(), /\/orders أوردرات مدينتي/);

  const agent = await Agent.findOne({ email: 'agent1@d5store.sa' });
  assert.equal(agent.telegramChatId, '111');
});

test('unknown email is refused with the short line', async () => {
  await bot.handleUpdate({ message: { chat: { id: 222 }, text: '/start' } });
  await bot.handleUpdate({ message: { chat: { id: 222 }, text: 'nobody@d5store.sa' } });
  assert.equal(last(), 'مفيش مندوب بالإيميل ده.');
});

test('an email already linked to another chat cannot be taken over', async () => {
  await makeAgent({ email: 'agent2@d5store.sa', city: 'الرياض', chatId: '333' });
  await bot.handleUpdate({ message: { chat: { id: 444 }, text: '/start' } });
  await bot.handleUpdate({ message: { chat: { id: 444 }, text: 'agent2@d5store.sa' } });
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
  assert.match(last(), /\/orders أوردرات مدينتي/);
  assert.match(last(), /\/done رقم — تم التسليم/);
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
  assert.equal(last(), 'ابعت /start الأول.');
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
