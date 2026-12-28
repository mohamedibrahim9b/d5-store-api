const fs = require('fs');
const path = require('path');
const Product = require('../models/Product');
const Setting = require('../models/Setting');
const Agent = require('../models/Agent');
const config = require('../config');

const products = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'products.json'), 'utf8'));
const storeSettings = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'settings.json'), 'utf8'));

/** Upserts the 21 showroom products + store settings, then the first admin. */
async function seedAll({ log = console.log } = {}) {
  let created = 0;
  let updated = 0;
  for (const p of products) {
    const existing = await Product.findOne({ sku: p.sku });
    if (existing) {
      existing.nameAr = p.nameAr;
      existing.desc = p.desc;
      existing.category = p.category;
      existing.sortOrder = p.sortOrder;
      await existing.save();
      updated += 1;
    } else {
      await Product.create(p);
      created += 1;
    }
  }

  const settings = await Setting.getStore();
  if (!settings.shipping || settings.shipping.length === 0) {
    settings.shipping = storeSettings.shipping;
    settings.markModified('shipping');
  }
  if (!settings.cities || settings.cities.length === 0) {
    settings.cities = storeSettings.cities;
    settings.markModified('cities');
  }
  const couponCount = settings.discounts ? Object.keys(Object.fromEntries(settings.discounts)).length : 0;
  if (couponCount === 0) {
    settings.discounts = storeSettings.discounts;
    settings.markModified('discounts');
  }
  settings.storeName = settings.storeName || storeSettings.storeName;
  settings.currencyLabel = settings.currencyLabel || storeSettings.currencyLabel;
  settings.taxRate = settings.taxRate || storeSettings.taxRate;
  if (storeSettings.whatsapp && !settings.whatsapp) settings.whatsapp = storeSettings.whatsapp;
  await settings.save();

  let adminMsg = 'admin untouched (ADMIN_EMAIL/ADMIN_PASSWORD not set)';
  if (config.admin.email && config.admin.password) {
    const existing = await Agent.findOne({ email: config.admin.email });
    if (!existing) {
      const admin = new Agent({
        name: config.admin.name || 'Admin',
        email: config.admin.email,
        role: 'admin',
        city: '',
      });
      await admin.setPassword(config.admin.password);
      await admin.save();
      adminMsg = 'admin created: ' + config.admin.email;
    } else {
      adminMsg = 'admin exists: ' + config.admin.email;
    }
  }

  // throwaway QA account, only when both env vars are set
  const qaEmail = (process.env.QA_ADMIN_EMAIL || '').trim().toLowerCase();
  const qaPassword = process.env.QA_ADMIN_PASSWORD || '';
  if (qaEmail && qaPassword) {
    const existingQa = await Agent.findOne({ email: qaEmail });
    if (!existingQa) {
      const qa = new Agent({ name: 'QA', email: qaEmail, role: 'admin', city: '' });
      await qa.setPassword(qaPassword);
      await qa.save();
      log('[seed] QA admin created: ' + qaEmail);
    }
  }

  log('[seed] products created=' + created + ' updated=' + updated);
  log('[seed] settings ok (shipping=' + settings.shipping.length + ', cities=' + settings.cities.length + ')');
  log('[seed] ' + adminMsg);
  return { created, updated };
}

module.exports = { seedAll };
