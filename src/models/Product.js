const mongoose = require('mongoose');

const productSchema = new mongoose.Schema(
  {
    sku: { type: String, required: true, unique: true, trim: true },
    nameAr: { type: String, required: true, trim: true },
    nameEn: { type: String, default: '', trim: true },
    desc: { type: String, default: '' },
    price: { type: Number, required: true, min: 0 },
    oldPrice: { type: Number, default: null, min: 0 },
    stock: { type: Number, default: 0, min: 0 },
    reserved: { type: Number, default: 0, min: 0 },
    glbPath: { type: String, default: '' },
    slot: { type: Number, default: null, min: 1, max: 120 },
    category: { type: String, default: '', index: true },
    sizes: { type: [String], default: [] },
    colors: { type: [String], default: [] },
    active: { type: Boolean, default: true, index: true },
    sortOrder: { type: Number, default: 0 },
  },
  { timestamps: true }
);

productSchema.virtual('available').get(function available() {
  return Math.max(0, (this.stock || 0) - (this.reserved || 0));
});

productSchema.set('toJSON', { virtuals: true });

productSchema.methods.publicView = function publicView() {
  return {
    sku: this.sku,
    nameAr: this.nameAr,
    nameEn: this.nameEn,
    desc: this.desc,
    price: this.price,
    oldPrice: this.oldPrice,
    stock: this.stock,
    available: Math.max(0, this.stock - this.reserved),
    glbPath: this.glbPath,
    slot: this.slot,
    category: this.category,
    sizes: this.sizes,
    colors: this.colors,
    active: this.active,
  };
};

module.exports = mongoose.model('Product', productSchema);
