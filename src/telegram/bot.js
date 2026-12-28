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

const pendingEmail = new Map();
let running = false;

async function linkAgent(chatId, email) {
  const agent = await Agent.findOne({ email: String(email).trim().toLowerCase(), role: 'agent', active: true });
  if (!agent) {
    await tg.sendMessage(chatId, 'مفيش مندوب بالإيميل ده.');
    return false;
  }
  /* الأمان: الحساب مربوط بشات واحد بس — حد تاني يعرف الإيميل ميقدرش ياخد شات المندوب */
  if (agent.telegramChatId && String(agent.telegramChatId) !== String(chatId)) {
    await tg.sendMessage(chatId, 'الإيميل ده مربوط بشات تاني. كلّم الأدمن.');
    return false;
  }
  agent.telegramChatId = String(chatId);
  await agent.save();
  pendingEmail.delete(String(chatId));
  await tg.sendMessage(
    chatId,
    'تم الربط: ' + agent.name + (agent.city ? ' — ' + agent.city : '') +
      (agent.city ? '' : '\n⚠️ مفيش مدينة على حسابك، كلّم الأدمن.') +
      '\n\n/orders أوردرات مدينتي\n/mine الأوردرات اللي معايا'
  );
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

async function handleCommand(msg) {
  const chatId = msg.chat.id;
  const text = (msg.text || '').trim();
  const parts = text.split(/\s+/);
  const cmd = parts[0].replace(/@.*$/, '').toLowerCase();
  const rest = parts.slice(1);

  const agent = await agentByChat(chatId);
  if (!agent && cmd !== '/start') return tg.sendMessage(chatId, 'ابعت /start الأول.');

  if (cmd === '/start') {
    if (agent) return tg.sendMessage(chatId, 'أهلاً ' + agent.name + '\n/orders أوردرات مدينتي\n/mine الأوردرات اللي معايا');
    pendingEmail.set(String(chatId), true);
    return tg.sendMessage(chatId, 'اكتب إيميلك اللي الأدمن عملك بيه الحساب.');
  }
  if (cmd === '/id') return tg.sendMessage(chatId, 'شاتك: <code>' + chatId + '</code>');

  if (cmd === '/orders') return sendAvailable(chatId, agent);
  if (cmd === '/mine') return sendMine(chatId, agent);

  if (cmd === '/done') {
    const order = await findAgentOrder(agent, rest[0]);
    if (!order) return tg.sendMessage(chatId, 'مفيش أوردر بالرقم ده معاك.');
    await orderService.changeStatus(order._id, 'delivered', { by: 'telegram:' + agent.email, note: 'تم التسليم من المندوب' });
    return tg.sendMessage(chatId, 'تم التسليم: ' + order.orderNumber);
  }

  if (cmd === '/fail') {
    const order = await findAgentOrder(agent, rest[0]);
    if (!order) return tg.sendMessage(chatId, 'مفيش أوردر بالرقم ده معاك.');
    const reason = rest.slice(1).join(' ') || 'رفض العميل';
    await orderService.changeStatus(order._id, 'returned', { by: 'telegram:' + agent.email, reason });
    return tg.sendMessage(chatId, 'مرتجع: ' + order.orderNumber + (reason ? ' — ' + reason : ''));
  }

  return tg.sendMessage(chatId, '/orders أوردرات مدينتي\n/mine الأوردرات اللي معايا\n/done رقم — تم التسليم\n/fail رقم — مرتجع');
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
    if (pendingEmail.has(String(chatId)) && text && !text.startsWith('/')) {
      return linkAgent(chatId, text);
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

module.exports = { startBot, notifyAgentsNewOrder, notifyAdminNewOrder, linkAgent, handleCommand, handleUpdate };
