const Product = require('../models/Product');
const Setting = require('../models/Setting');
const ApiError = require('../utils/ApiError');
const { round2 } = require('../utils/money');

/**
 * Prices an order entirely on the server from the database.
 * The client only sends sku + qty (+ optional size/color).
 */
async function priceItems(rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw ApiError.badRequest('EMPTY_CART', 'السلة فاضية');
  }
  if (rawItems.length > 40) {
    throw ApiError.badRequest('TOO_MANY_ITEMS', 'عدد المنتجات في الطلب كبير');
  }

  const merged = new Map();
  for (const raw of rawItems) {
    const sku = String(raw.sku || '').trim();
    const qty = Math.floor(Number(raw.qty));
    if (!sku) throw ApiError.badRequest('ITEM_WITHOUT_SKU', 'منتج بدون رمز');
    if (!Number.isFinite(qty) || qty < 1 || qty > 20) {
      throw ApiError.badRequest('BAD_QTY', 'كمية غير صحيحة', { sku });
    }
    const size = String(raw.size || '').slice(0, 40);
    const color = String(raw.color || '').slice(0, 40);
    const key = `${sku}|${size}|${color}`;
    const prev = merged.get(key);
    if (prev) prev.qty += qty;
    else merged.set(key, { sku, qty, size, color });
  }

  const skus = [...new Set([...merged.values()].map((i) => i.sku))];
  const products = await Product.find({ sku: { $in: skus } });
  const bySku = new Map(products.map((p) => [p.sku, p]));

  const items = [];
  for (const line of merged.values()) {
    const p = bySku.get(line.sku);
    if (!p) throw ApiError.badRequest('UNKNOWN_PRODUCT', 'منتج غير موجود', { sku: line.sku });
    if (!p.active) throw ApiError.conflict('PRODUCT_INACTIVE', 'منتج غير متاح للبيع', { sku: line.sku });
    items.push({
      sku: p.sku,
      name: p.nameAr,
      price: p.price,
      qty: line.qty,
      size: line.size,
      color: line.color,
    });
  }
  return items;
}

function computeTotals(items, settings, { couponCode = '', shippingMethod = 'standard' } = {}) {
  const subtotal = round2(items.reduce((sum, i) => sum + i.price * i.qty, 0));

  const code = String(couponCode || '').trim().toUpperCase();
  const discounts = settings.discounts instanceof Map ? Object.fromEntries(settings.discounts) : settings.discounts || {};
  const rate = code && discounts[code] ? Number(discounts[code]) : 0;
  const discount = round2(subtotal * rate);

  const methods = (settings.shipping || []).filter((s) => s.active !== false);
  const method = methods.find((s) => s.id === shippingMethod) || methods[0] || { id: 'standard', name: 'توصيل', price: 0 };
  let shippingCost = round2(method.price || 0);
  const threshold = Number(settings.freeShippingThreshold || 0);
  if (threshold > 0 && subtotal - discount >= threshold) shippingCost = 0;

  const vat = round2((subtotal - discount) * Number(settings.taxRate || 0));
  const total = round2(subtotal - discount + shippingCost + vat);

  return {
    subtotal,
    discount,
    shippingCost,
    vat,
    total,
    couponCode: rate > 0 ? code : '',
    couponRate: rate,
    shippingMethod: method.id,
    shippingName: method.name,
  };
}

async function getStoreSettings() {
  return Setting.getStore();
}

module.exports = { priceItems, computeTotals, getStoreSettings };
