const test = require('node:test');
const assert = require('node:assert');
const { newOrderMessage, customerMessage } = require('../src/telegram/messages');

const order = {
  orderNumber: 'D5-100042',
  customer: { name: 'سارة', phone: '0551234567', city: 'الرياض', district: 'العليا', address: 'شارع التحلية 12', notes: '' },
  items: [
    { name: 'حذاء كعب عالٍ أسود', qty: 1, price: 449 },
    { name: 'شنطة جلد سوداء', qty: 2, price: 899 },
  ],
  total: 2577.35,
};

test('new order message carries number, city, pieces and COD total', () => {
  const text = newOrderMessage(order);
  assert.match(text, /D5-100042/);
  assert.match(text, /الرياض/);
  assert.match(text, /عدد القطع: 3/);
  assert.match(text, /2,577\.35/);
});

test('customer message carries phone and the done/fail hints', () => {
  const text = customerMessage(order);
  assert.match(text, /0551234567/);
  assert.match(text, /\/done D5-100042/);
  assert.match(text, /\/fail D5-100042/);
});
