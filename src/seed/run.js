/**
 * Seeds products + store settings from the D5 showroom config, and makes sure
 * the first admin exists. Safe to run more than once (upserts by sku/email).
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { connect, disconnect } = require('../db');
const Product = require('../models/Product');
const Setting = require('../models/Setting');
const Agent = require('../models/Agent');
const config = require('../config');

const products = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'products.json'), 'utf8'));
const storeSettings = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'settings.json'), 'utf8'));

async function run() {
  await connect();

  let created = 0;
  let updated = 0;
  for (const p of products) {
    const existing = await Product.findOne({ sku: p.sku });
    if (existing) {
      // never touch stock/reserved on an existing product
      existing.nameAr = p.nameAr;
      existing.desc = p.desc;
      existing.category = p.category;
      existing.sortOrder = p.sortOrder;
      if (existing.price === undefined || existing.price === null) existing.price = p.price;
      await existing.save();
      updated += 1;
    } else {
      await Product.create(p);
      created += 1;
    }
  }

  const settings = await Setting.getStore();
  if (!settings.shipping || settings.shipping.length === 0) settings.shipping = storeSettings.shipping;
  if (!settings.cities || settings.cities.length === 0) settings.cities = storeSettings.cities;
  if (!settings.discounts || Object.keys(settings.discounts || {}).length === 0) {
    settings.discounts = storeSettings.discounts;
  }
  settings.storeName = settings.storeName || storeSettings.storeName;
  settings.currencyLabel = settings.currencyLabel || storeSettings.currencyLabel;
  settings.taxRate = settings.taxRate || storeSettings.taxRate;
  if (storeSettings.whatsapp && !settings.whatsapp) settings.whatsapp = storeSettings.whatsapp;
  await settings.save();

  let adminMsg = 'admin untouched';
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

  console.log('[seed] products created=' + created + ' updated=' + updated);
  console.log('[seed] settings ok (shipping=' + settings.shipping.length + ', cities=' + settings.cities.length + ')');
  console.log('[seed] ' + adminMsg);
  await disconnect();
}

run().catch(async (err) => {
  console.error('[seed] failed', err);
  process.exit(1);
});
