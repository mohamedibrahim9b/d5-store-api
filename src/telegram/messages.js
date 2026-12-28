const money = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ر.س';

function newOrderMessage(order) {
  const items = order.items.map((i) => '• ' + i.name + ' ×' + i.qty).join('\n');
  const pieces = order.items.reduce((s, i) => s + i.qty, 0);
  return [
    '<b>' + order.orderNumber + '</b> — ' + order.customer.city + (order.customer.district ? ' — ' + order.customer.district : ''),
    pieces + ' قطعة · تحصيل <b>' + money(order.total) + '</b>',
    '',
    items,
  ].join('\n');
}

function customerMessage(order) {
  return [
    '<b>' + order.orderNumber + '</b>',
    order.customer.name,
    '<code>' + order.customer.phone + '</code>',
    order.customer.city + (order.customer.district ? ' — ' + order.customer.district : '') + ' — ' + order.customer.address,
    order.customer.notes ? order.customer.notes : '',
    'التحصيل: <b>' + money(order.total) + '</b>',
    '',
    '/done ' + order.orderNumber + ' — تم التسليم',
    '/fail ' + order.orderNumber + ' — مرتجع',
  ]
    .filter(Boolean)
    .join('\n');
}

module.exports = { newOrderMessage, customerMessage, money };
