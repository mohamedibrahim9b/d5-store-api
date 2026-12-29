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
const { newOrderMessage, customerMessage, cancelledMessage, money } = require('./messages');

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

async function askEmail(chatId, note) {
  pending.set(String(chatId), { step: 'email', email: '' });
  const line = note ? note + '\n\n' : '';
  await tg.sendMessage(chatId, line + 'اكتب إيميلك اللي الأدمن عملك بيه الحساب.');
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

  const agent = await Agent.findOne({ email: st.email, active: true });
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
  /* شات واحد = حساب واحد: لو الشات ده مربوط بحساب تاني (مندوب مثلاً)، نفكّه
     عشان مفيش إشعارات مكررة ولا رسايل متضاربة */
  await Agent.updateMany({ telegramChatId: String(chatId), _id: { $ne: agent._id } }, { $set: { telegramChatId: null } });
  agent.telegramChatId = String(chatId);
  await agent.save();
  if (agent.role === 'admin') {
    console.log('[telegram] admin linked to chat ' + chatId + ' (' + agent.email + ')');
    return tg.sendMessage(chatId, 'تم الربط ✅\nهيوصلك هنا إشعار كل أوردر جديد، والأوردرات اللي مستنية مندوب.');
  }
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

/** أي حساب مربوط بالشات — مندوب أو أدمن (الأدمن محتاج الشات عشان إشعار الأوردرات) */
async function userByChat(chatId) {
  return Agent.findOne({ telegramChatId: String(chatId), active: true });
}

/** كل شاتات الأدمن: اللي في الإعدادات + أي أدمن عامل /login في البوت */
async function adminChatIds() {
  const ids = [];
  const fromEnv = String(tg.adminChatId() || '').trim();
  if (fromEnv) ids.push(fromEnv);
  const admins = await Agent.find({ role: 'admin', active: true, telegramChatId: { $nin: [null, ''] } });
  for (const a of admins) {
    const id = String(a.telegramChatId || '').trim();
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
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
  /* /id لازم يشتغل قبل الدخول — عشان تقدر تعرف رقم الشات وتحطه في الإعدادات */
  if (!agent && cmd !== '/start' && cmd !== '/login' && cmd !== '/id') {
    const linked = await userByChat(chatId);
    if (linked && linked.role === 'admin') {
      if (cmd === '/logout') { linked.telegramChatId = null; await linked.save(); pending.delete(String(chatId)); return tg.sendMessage(chatId, 'تم الخروج'); }
      return tg.sendMessage(chatId, 'انت داخل كأدمن: ' + linked.email + '\nالأوردرات بتتدار من الداشبورد، وإشعارات كل أوردر جديد بتوصلك هنا.');
    }
    return tg.sendMessage(chatId, 'ابعت /login الأول.');
  }

  if (cmd === '/start' || cmd === '/login') {
    /* مربوط بحساب؟ نسمح بتبديله بالإيميل التاني بدل ما نقفله — شات واحد لحساب واحد */
    const linkedNow = await userByChat(chatId);
    if (linkedNow) return askEmail(chatId, 'انت مربوط حالياً بـ: ' + linkedNow.email + '\nلو عايز تفضل زي ما انت، اكتب /logout وخلاص.');
    return askEmail(chatId);
  }

  if (cmd === '/logout') {
    const current = await userByChat(chatId);
    if (!current) return tg.sendMessage(chatId, 'انت مش داخل أصلاً.');
    current.telegramChatId = null;
    await current.save();
    pending.delete(String(chatId));
    return tg.sendMessage(chatId, 'تم الخروج');
  }
  if (cmd === '/id') {
    const linked = await userByChat(chatId);
    /* نسجّل الرقم في اللوج عشان نقدر نضبط إشعارات الأدمن من غير ما نطلب من حد ينسخه */
    console.log('[telegram] /id from chat ' + chatId + (linked ? ' linked=' + linked.email : ' unlinked'));
    const who = linked ? '\nمربوط بـ: ' + linked.email + (linked.role === 'admin' ? ' (أدمن)' : '') : '';
    return tg.sendMessage(chatId, 'شاتك: <code>' + chatId + '</code>' + who);
  }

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
      const msg = {
        ORDER_CANCELLED: 'الطلب ده اتلغى خلاص',
        ORDER_CLOSED: 'الطلب ده خلص خلاص',
        ALREADY_TAKEN: 'حد تاني خده',
        NOT_AVAILABLE: 'الطلب مش متاح دلوقتي',
        OTHER_CITY: 'الطلب في مدينة تانية',
        NO_CITY: 'مفيش مدينة على حسابك، كلّم الأدمن',
      }[err.code] || 'تعذر استلام الطلب';
      console.error('[telegram] claim failed ' + (err.code || '') + ' ' + err.message);
      await tg.answerCallback(query.id, msg);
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
  const admins = await adminChatIds();
  const agents = await Agent.find({ role: 'agent', active: true, telegramChatId: { $ne: null }, city: order.customer.city });
  for (const agent of agents) {
    /* لو الشات ده شات أدمن كمان، الأدمن بياخد إشعاره — مش هنبعتله مرتين */
    if (admins.includes(String(agent.telegramChatId))) continue;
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

/** Tell the admin chat that a new order landed. Loud when it cannot send. */
async function notifyAdminNewOrder(order) {
  if (!tg.token()) {
    console.error('[telegram] admin notify skipped: no bot token (' + order.orderNumber + ')');
    return;
  }
  const ids = await adminChatIds();
  if (!ids.length) {
    console.error('[telegram] admin notify skipped: no admin chat id — set TELEGRAM_ADMIN_CHAT_ID or /login as admin in the bot (' + order.orderNumber + ')');
    return;
  }
  for (const chatId of ids) {
    try {
      await tg.sendMessage(
        chatId,
        '🛒 <b>أوردر جديد</b>\n<b>' + order.orderNumber + '</b> — ' + order.customer.city + '\n' +
          order.items.reduce((s, i) => s + i.qty, 0) + ' قطعة · تحصيل ' + money(order.total) +
          '\nللتحويل لـ«مؤكد»: الداشبورد → الأوردرات'
      );
      console.log('[telegram] admin notified about ' + order.orderNumber + ' → ' + chatId);
    } catch (err) {
      console.error('[telegram] admin notify FAILED for ' + order.orderNumber + ' → ' + chatId + ': ' + err.message);
    }
  }
}

/** Tell the assigned agent his order was cancelled. */
async function notifyAgentOrderCancelled(order, reason) {
  if (!tg.token()) return;
  if (!order.agentId) return;
  const agent = await Agent.findById(order.agentId);
  if (!agent || !agent.telegramChatId) {
    console.error('[telegram] cancel notice skipped: agent not linked (' + order.orderNumber + ')');
    return;
  }
  try {
    await tg.sendMessage(agent.telegramChatId, cancelledMessage(order, reason));
    console.log('[telegram] agent ' + agent.email + ' told ' + order.orderNumber + ' was cancelled');
  } catch (err) {
    console.error('[telegram] cancel notice FAILED for ' + order.orderNumber + ': ' + err.message);
  }
}

/** Confirmed orders nobody took in 10 minutes go to the admin chat. */
function startUnclaimedWatch() {
  if (!tg.token()) return;
  setInterval(async () => {
    try {
      const ids = await adminChatIds();
      if (!ids.length) return;
      const cutoff = new Date(Date.now() - 10 * 60 * 1000);
      const stale = await Order.find({ status: 'confirmed', agentId: null, confirmedAt: { $lte: cutoff } }).limit(20);
      for (const order of stale) {
        for (const chatId of ids) {
          try {
            await tg.sendMessage(
              chatId,
              '⚠️ أوردر مستني مندوب أكتر من ١٠ دقايق\n<b>' + order.orderNumber + '</b> — ' + order.customer.city + ' — ' + money(order.total)
            );
          } catch (err) {
            console.error('[telegram] watch send FAILED for ' + order.orderNumber + ': ' + err.message);
          }
        }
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

module.exports = { startBot, notifyAgentsNewOrder, notifyAdminNewOrder, notifyAgentOrderCancelled, linkAgent, handleCommand, handleUpdate, takePassword, takeEmail };
