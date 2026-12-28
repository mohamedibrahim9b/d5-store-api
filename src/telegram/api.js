/** Minimal Telegram Bot API client (global fetch, no extra dependency). */
function token() {
  return process.env.TELEGRAM_BOT_TOKEN || '';
}

async function call(method, payload) {
  const t = token();
  if (!t) throw new Error('TELEGRAM_BOT_TOKEN is not set');
  const res = await fetch('https://api.telegram.org/bot' + t + '/' + method, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!data.ok) throw new Error('telegram ' + method + ': ' + (data.description || res.status));
  return data.result;
}

const sendMessage = (chatId, text, extra = {}) =>
  call('sendMessage', { chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, ...extra });

const answerCallback = (id, text) => call('answerCallbackQuery', { callback_query_id: id, text });

const editMessage = (chatId, messageId, text, extra = {}) =>
  call('editMessageText', { chat_id: chatId, message_id: messageId, text, parse_mode: 'HTML', ...extra });

const deleteMessage = (chatId, messageId) => call('deleteMessage', { chat_id: chatId, message_id: messageId });

const getUpdates = (offset, timeout = 25) => call('getUpdates', { offset, timeout, allowed_updates: ['message', 'callback_query'] });

const setMyCommands = () =>
  call('setMyCommands', {
    commands: [
      { command: 'orders', description: 'الأوردرات المتاحة في مدينتي' },
      { command: 'mine', description: 'الأوردرات اللي معايا' },
      { command: 'done', description: 'تم التسليم: /done D5-100001' },
      { command: 'fail', description: 'مرتجع: /fail D5-100001 السبب' },
      { command: 'login', description: 'دخول بحساب المندوب' },
      { command: 'logout', description: 'خروج من الحساب' },
    ],
  });

module.exports = {
  call,
  sendMessage,
  deleteMessage,
  answerCallback,
  editMessage,
  getUpdates,
  setMyCommands,
  token,
  adminChatId: () => process.env.TELEGRAM_ADMIN_CHAT_ID || '',
};
