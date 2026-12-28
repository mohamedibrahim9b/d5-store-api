/**
 * Telegram bot for delivery agents.
 *
 * An agent opens the bot, sends /start and gives the email the admin created for
 * him; the chat id is linked to that account. Confirmed orders in his city are
 * pushed with a "استلم" button, and he closes them with /done or /fail.
 *
 * Without TELEGRAM_BOT_TOKEN the bot does not start; the rest of the API works.
 */
const Agent = require('../models/Agent');
const Order = require('../models/Order');
const orderService = require('../services/orderService');
const tg = require('./api');
const { newOrderMessage, customerMessage, money } = require('./messages');

/* الربط على خطوتين: إيميل، وبعده باسوورد. الباسوورد بتتمسح من الشات فورًا
   ومبتتسجلش في أي مكان — اللي بيتحفظ هو chatId بس. */
const pending = new Map(); // chatId -> { step: 'email' | 'password', email }
const attempts = new Map(); // chatId -> { count, firstAt, blockedUntil }
const MENU = '/orders — أوردرات مدينتي\n/mine — اللي معايا\n/done — تسليم\n/fail — مرتجع\n/login — دخول\n/logout — خروج';
const MAX_TRIES = 5;
const TRY_WINDOW = 15 * 60 * 1000;
const BLOCK_FOR = 15 * 60 * 1000;
let running = false;

function blockedFor(chatId) {
  const a = attempts.get(String(chatId));
  if (!a) return 0;
  if (a.blockedUntil && a.blockedUntil > Date.now()) return a.blockedUntil - Date.now();
  if (a.blockedUntil && a.blockedUntil <= Date.now()) attempts.delete(String(chatId));
  return 0;
}

function noteWrong(chatId) {
  const key = String(chatId);
  const now = Date.now();
  const a = attempts.get(key);
  if (!a || now - a.firstAt > TRY_WINDOW) {
    attempts.set(key, { count: 1, firstAt: now, blockedUntil: 0 });
    return MAX_TRIES - 1;
  }
  a.count += 1;
  if (a.count >= MAX_TRIES) a.blockedUntil = now + BLOCK_FOR;
  return Math.max(0, MAX_TRIES - a.count);
}

async function askEmail(chatId) {
  pending.set(String(chatId), { step: 'email', email: '' });
  await tg.sendMessage(chatId, 'اكتب إيميلك اللي الأدمن عملك بيه الحساب.');
}

async function takeEmail(chatId, text) {
  const email = String(text || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return tg.sendMessage(chatId, 'الإيميل مش صح. اكتبه تاني.');
  }
  pending.set(String(chatId), { step: 'password', email });
  return tg.sendMessage(chatId, 'ابعت باسوورد حسابك. همسح الرسالة على طول.');
}

async function takePassword(chatId, messageId, password) {
  /* ١) امسح رسالة الباسوورد قبل أي حاجة تانية */
  if (messageId) {
    try { await tg.deleteMessage(chatId, messageId); } catch (e) { /* تليجرام ممكن يرفض لو الرسالة قديمة */ }
  }
  const st = pending.get(String(chatId));
  if (!st || st.step !== 'password') return null;

  const left = blockedFor(chatId);
  if (left) return tg.sendMessage(chatId, 'محاولات كتير. جرّب بعد ' + Math.ceil(left / 60000) + ' دقيقة.');

  const agent = await Agent.findOne({ email: st.email, role: 'agent', active: true });
  const ok = agent && password && (await agent.checkPassword(password));
  if (!ok) {
    const remaining = noteWrong(chatId);
    if (remaining <= 0) return tg.sendMessage(chatId, 'محاولات كتير. جرّب بعد ١٥ دقيقة.');
    return tg.sendMessage(chatId, 'الإيميل أو الباسوورد غلط. ابعت الباسوورد تاني.');
  }

  attempts.delete(String(chatId));
  pending.delete(String(chatId));

  if (agent.telegramChatId && String(agent.telegramChatId) !== String(chatId)) {
    return tg.sendMessage(chatId, 'الإيميل ده مربوط بشات تاني. كلّم الأدمن.');
  }
  agent.telegramChatId = String(chatId);
  await agent.save();
  return tg.sendMessage(chatId, agent.name ? 'تم الربط: ' + agent.name : 'تم الربط ✅');
}

/** توافق قديم: ربط مباشر بالإيميل من غير باسوورد (مستخدمش في البوت). */
async function linkAgent(chatId, email) {
  const st = { email: String(email || '').trim().toLowerCase() };
  const agent = await Agent.findOne({ email: st.email, role: 'agent', active: true });
  if (!agent) return false;
  if (agent.telegramChatId && String(agent.telegramChatId) !== String(chatId)) return false;
  agent.telegramChatId = String(chatId);
  await agent.save();
  return true;
}

async function agentByChat(chatId) {
  return Agent.findOne({ telegramChatId: String(chatId), role: 'agent', active: true });
}

async function availableOrders(agent) {
  const filter = { status: 'confirmed', agentId: null };
  if (agent.city) filter['customer.city'] = agent.city;
  return Order.find(filter).sort({ createdAt: 1 }).limit(10);
}

async function sendAvailable(chatId, agent) {
  /* مندوب من غير مدينة ميشوفش أوردرات مدن تانية */
  if (!agent.city) return tg.sendMessage(chatId, 'مفيش مدينة على حسابك، كلّم الأدمن.');
  const orders = await availableOrders(agent);
  if (!orders.length) return tg.sendMessage(chatId, 'مفيش أوردرات في مدينتك دلوقتي.');
  for (const order of orders) {
    await tg.sendMessage(chatId, newOrderMessage(order), {
      reply_markup: { inline_keyboard: [[{ text: 'استلم الطلب', callback_data: 'claim:' + order._id }]] },
    });
  }
}

async function sendMine(chatId, agent) {
  const orders = await Order.find({
    agentId: agent._id,
    status: { $in: ['assigned', 'out_for_delivery'] },
  }).sort({ assignedAt: -1 });
  if (!orders.length) return tg.sendMessage(chatId, 'مفيش أوردرات معاك دلوقتي.');
  for (const order of orders) await tg.sendMessage(chatId, customerMessage(order));
}

async function findAgentOrder(agent, orderNumber) {
  return Order.findOne({
    agentId: agent._id,
    orderNumber: String(orderNumber || '').trim().toUpperCase(),
    status: { $in: ['assigned', 'out_for_delivery'] },
  });
}

/** /done و /fail: بالرقم لو اتبعت، أو على الأوردر الوحيد المفتوح لو معاه واحد بس. */
async function handleClose(chatId, agent, cmd, rest) {
  const isDone = cmd === '/done';
  const numbers = rest.filter((p) => /^D5-\d+$/i.test(p));
  const reason = rest.filter((p) => !/^D5-\d+$/i.test(p)).join(' ');

  if (!numbers.length) {
    const open = await Order.find({ agentId: agent._id, status: { $in: ['assigned', 'out_for_delivery'] } }).sort({ assignedAt: 1 });
    if (!open.length) return tg.sendMessage(chatId, 'مفيش أوردر مفتوح معاك.');
    if (open.length > 1) {
      const lines = open.map((o) => o.orderNumber + ' — ' + o.customer.city + ' — ' + money(o.total)).join('\n');
      return tg.sendMessage(chatId, 'معاك ' + open.length + ' أوردر. ابعت رقم الأوردر:\n' + lines);
    }
    return closeOrder(chatId, agent, open[0], isDone, reason);
  }

  const order = await findAgentOrder(agent, numbers[0]);
  if (!order) return tg.sendMessage(chatId, 'مفيش أوردر بالرقم ده معاك.');
  return closeOrder(chatId, agent, order, isDone, reason);
}

async function closeOrder(chatId, agent, order, isDone, reason) {
  if (isDone) {
    await orderService.changeStatus(order._id, 'delivered', { by: 'telegram:' + agent.email, note: 'تم التسليم من المندوب' });
    return tg.sendMessage(chatId, 'تم التسليم: ' + order.orderNumber);
  }
  const why = String(reason || '').trim() || 'مرتجع';
  await orderService.changeStatus(order._id, 'returned', { by: 'telegram:' + agent.email, reason: why });
  return tg.sendMessage(chatId, 'مرتجع: ' + order.orderNumber);
}

async function handleCommand(msg) {
  const chatId = msg.chat.id;
  const text = (msg.text || '').trim();
  const parts = text.split(/\s+/);
  const cmd = parts[0].replace(/@.*$/, '').toLowerCase();
  const rest = parts.slice(1);

  const agent = await agentByChat(chatId);
  if (!agent && cmd !== '/start' && cmd !== '/login') return tg.sendMessage(chatId, 'ابعت /login الأول.');

  if (cmd === '/start' || cmd === '/login') {
    if (agent) return tg.sendMessage(chatId, 'انت داخل بالفعل: ' + agent.name + '\n/logout للخروج');
    return askEmail(chatId);
  }

  if (cmd === '/logout') {
    const current = await agentByChat(chatId);
    if (!current) return tg.sendMessage(chatId, 'انت مش داخل أصلاً.');
    current.telegramChatId = null;
    await current.save();
    pending.delete(String(chatId));
    return tg.sendMessage(chatId, 'تم الخروج');
  }
  if (cmd === '/id') return tg.sendMessage(chatId, 'شاتك: <code>' + chatId + '</code>');

  if (cmd === '/orders') return sendAvailable(chatId, agent);
  if (cmd === '/mine') return sendMine(chatId, agent);

  if (cmd === '/done' || cmd === '/fail') {
    return handleClose(chatId, agent, cmd, rest);
  }

  return tg.sendMessage(chatId, MENU);
}

async function handleCallback(query) {
  const chatId = query.message.chat.id;
  const data = query.data || '';
  const agent = await agentByChat(chatId);
  if (!agent) return tg.answerCallback(query.id, 'ابعت /start الأول');
  if (data.startsWith('claim:')) {
    try {
      const order = await orderService.claimOrder(data.slice(6), agent, { by: 'telegram' });
      await tg.answerCallback(query.id, 'تم استلام الطلب');
      await tg.editMessage(chatId, query.message.message_id, newOrderMessage(order) + '\n\n✅ <b>الطلب معاك</b>');
      await tg.sendMessage(chatId, customerMessage(order));
    } catch (err) {
      await tg.answerCallback(query.id, err.code === 'ALREADY_TAKEN' ? 'حد تاني خده' : 'تعذر استلام الطلب');
    }
  }
}

/** One Telegram update in: a message (command, or the email after /start) or a button press. */
async function handleUpdate(update) {
  if (update && update.message) {
    const chatId = update.message.chat.id;
    const text = (update.message.text || '').trim();
    const st = pending.get(String(chatId));
    if (st && text && !text.startsWith('/')) {
      if (st.step === 'email') return takeEmail(chatId, text);
      if (st.step === 'password') return takePassword(chatId, update.message.message_id, text);
    }
    return handleCommand(update.message);
  }
  if (update && update.callback_query) return handleCallback(update.callback_query);
  return null;
}

async function pollLoop() {
  let offset = 0;
  while (running) {
    try {
      const updates = await tg.getUpdates(offset);
      for (const update of updates) {
        offset = update.update_id + 1;
        try {
          await handleUpdate(update);
        } catch (err) {
          console.error('[telegram] update failed', err.message);
        }
      }
    } catch (err) {
      console.error('[telegram] poll failed', err.message);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

/** Push a newly confirmed order to every active agent in its city. */
async function notifyAgentsNewOrder(order) {
  if (!tg.token()) return;
  const agents = await Agent.find({ role: 'agent', active: true, telegramChatId: { $ne: null }, city: order.customer.city });
  for (const agent of agents) {
    try {
      await tg.sendMessage(agent.telegramChatId, newOrderMessage(order), {
        reply_markup: { inline_keyboard: [[{ text: 'استلم الطلب', callback_data: 'claim:' + order._id }]] },
      });
      console.log('[telegram] notified agent ' + agent.email + ' about ' + order.orderNumber);
    } catch (err) {
      console.error('[telegram] notify failed', err.message);
    }
  }
}

/** Tell the admin chat that a new order landed. */
async function notifyAdminNewOrder(order) {
  if (!tg.token() || !tg.adminChatId()) return;
  try {
    await tg.sendMessage(
      tg.adminChatId(),
      '🛒 <b>أوردر جديد</b>\n<b>' + order.orderNumber + '</b> — ' + order.customer.city + '\n' +
        order.items.reduce((s, i) => s + i.qty, 0) + ' قطعة · تحصيل ' + money(order.total) +
        '\nللتحويل لـ«مؤكد»: الداشبورد → الأوردرات'
    );
    console.log('[telegram] admin notified about ' + order.orderNumber);
  } catch (err) {
    console.error('[telegram] admin notify failed', err.message);
  }
}

/** Confirmed orders nobody took in 10 minutes go to the admin chat. */
function startUnclaimedWatch() {
  if (!tg.token() || !tg.adminChatId()) return;
  setInterval(async () => {
    try {
      const cutoff = new Date(Date.now() - 10 * 60 * 1000);
      const stale = await Order.find({ status: 'confirmed', agentId: null, confirmedAt: { $lte: cutoff } }).limit(20);
      for (const order of stale) {
        await tg.sendMessage(
          tg.adminChatId(),
          '⚠️ أوردر مستني مندوب أكتر من ١٠ دقايق\n<b>' + order.orderNumber + '</b> — ' + order.customer.city + ' — ' + money(order.total)
        );
      }
    } catch (err) {
      console.error('[telegram] watch failed', err.message);
    }
  }, 5 * 60 * 1000).unref();
}

function startBot() {
  if (!tg.token()) {
    console.log('[telegram] TELEGRAM_BOT_TOKEN not set — bot disabled');
    return false;
  }
  running = true;
  tg.setMyCommands().catch(() => {});
  pollLoop();
  startUnclaimedWatch();
  console.log('[telegram] bot started');
  return true;
}

module.exports = { startBot, notifyAgentsNewOrder, notifyAdminNewOrder, linkAgent, handleCommand, handleUpdate, takePassword, takeEmail };
