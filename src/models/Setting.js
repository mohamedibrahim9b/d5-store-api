const mongoose = require('mongoose');

const shippingSchema = new mongoose.Schema(
  { id: String, name: String, price: Number, active: { type: Boolean, default: true } },
  { _id: false }
);

const settingSchema = new mongoose.Schema(
  {
    key: { type: String, unique: true, default: 'store' },
    storeName: { type: String, default: 'متجر D5' },
    currency: { type: String, default: 'SAR' },
    currencyLabel: { type: String, default: 'ر.س' },
    taxRate: { type: Number, default: 0.15 },
    whatsapp: { type: String, default: '' },
    shipping: { type: [shippingSchema], default: [] },
    discounts: { type: Map, of: Number, default: {} },
    cities: { type: [String], default: [] },
    freeShippingThreshold: { type: Number, default: 0 },
    codFee: { type: Number, default: 0 },
  },
  { timestamps: true }
);

settingSchema.statics.getStore = async function getStore() {
  let doc = await this.findOne({ key: 'store' });
  if (!doc) doc = await this.create({ key: 'store' });
  return doc;
};

module.exports = mongoose.model('Setting', settingSchema);
