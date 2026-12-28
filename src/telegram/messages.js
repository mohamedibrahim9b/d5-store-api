const money = (n) => Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ر.س';

function newOrderMessage(order) {
  const items = order.items.map((i) => '• ' + i.name + ' ×' + i.qty).join('\n');
  return [
    '<b>طلب جديد جاهز للتوزيع</b>',
    'رقم الطلب: <b>' + order.orderNumber + '</b>',
    'المدينة: ' + order.customer.city + (order.customer.district ? ' — ' + order.customer.district : ''),
    'عدد القطع: ' + order.items.reduce((s, i) => s + i.qty, 0),
    'الإجمالي (تحصيل عند الاستلام): <b>' + money(order.total) + '</b>',
    '',
    items,
  ].join('\n');
}

function customerMessage(order) {
  return [
    '<b>' + order.orderNumber + '</b> — بيانات العميل',
    'الاسم: ' + order.customer.name,
    'الجوال: <code>' + order.customer.phone + '</code>',
    'العنوان: ' + order.customer.city + (order.customer.district ? ' — ' + order.customer.district : '') + ' — ' + order.customer.address,
    order.customer.notes ? 'ملاحظات: ' + order.customer.notes : '',
    'التحصيل: <b>' + money(order.total) + '</b>',
    '',
    'لما تسلّم: /done ' + order.orderNumber,
    'لو العميل رفض: /fail ' + order.orderNumber + ' السبب',
  ]
    .filter(Boolean)
    .join('\n');
}

module.exports = { newOrderMessage, customerMessage, money };
