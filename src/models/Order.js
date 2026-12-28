const mongoose = require('mongoose');

const ORDER_STATUS = [
  'new',
  'awaiting_confirm',
  'confirmed',
  'assigned',
  'out_for_delivery',
  'delivered',
  'cancelled',
  'returned',
];

const ORDER_STATUS_AR = {
  new: 'جديد',
  awaiting_confirm: 'بانتظار التأكيد',
  confirmed: 'مؤكد',
  assigned: 'مع المندوب',
  out_for_delivery: 'في الطريق',
  delivered: 'تم التسليم',
  cancelled: 'ملغي',
  returned: 'مرتجع',
};

const itemSchema = new mongoose.Schema(
  {
    sku: { type: String, required: true },
    name: { type: String, required: true },
    price: { type: Number, required: true, min: 0 },
    qty: { type: Number, required: true, min: 1 },
    size: { type: String, default: '' },
    color: { type: String, default: '' },
  },
  { _id: false }
);

const orderSchema = new mongoose.Schema(
  {
    orderNumber: { type: String, required: true, unique: true, index: true },
    idempotencyKey: { type: String, default: null },
    sessionId: { type: String, default: '', index: true },
    customer: {
      name: { type: String, required: true },
      phone: { type: String, required: true, index: true },
      email: { type: String, default: '' },
      city: { type: String, required: true, index: true },
      district: { type: String, default: '' },
      address: { type: String, required: true },
      notes: { type: String, default: '' },
    },
    items: { type: [itemSchema], validate: (v) => Array.isArray(v) && v.length > 0 },
    subtotal: { type: Number, required: true, min: 0 },
    discount: { type: Number, default: 0, min: 0 },
    shippingCost: { type: Number, default: 0, min: 0 },
    vat: { type: Number, default: 0, min: 0 },
    total: { type: Number, required: true, min: 0 },
    currency: { type: String, default: 'SAR' },
    couponCode: { type: String, default: '' },
    shippingMethod: { type: String, default: 'standard' },
    payment: { type: String, enum: ['cod'], default: 'cod' },
    status: { type: String, enum: ORDER_STATUS, default: 'awaiting_confirm', index: true },
    agentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Agent', default: null, index: true },
    assignmentHistory: [
      {
        _id: false,
        action: { type: String },
        agentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Agent', default: null },
        by: { type: String, default: '' },
        note: { type: String, default: '' },
        at: { type: Date, default: Date.now },
      },
    ],
    timeline: [
      {
        _id: false,
        status: { type: String },
        by: { type: String, default: '' },
        note: { type: String, default: '' },
        at: { type: Date, default: Date.now },
      },
    ],
    cancelReason: { type: String, default: '' },
    stockState: {
      type: String,
      enum: ['reserved', 'released', 'delivered', 'returned'],
      default: 'reserved',
    },
    confirmedAt: { type: Date, default: null },
    assignedAt: { type: Date, default: null },
    deliveredAt: { type: Date, default: null },
    closedAt: { type: Date, default: null },
    ip: { type: String, default: '' },
    userAgent: { type: String, default: '' },
  },
  { timestamps: true }
);

orderSchema.index({ idempotencyKey: 1 }, { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } });
orderSchema.index({ status: 1, createdAt: -1 });
orderSchema.index({ 'customer.city': 1, status: 1 });

orderSchema.methods.publicView = function publicView() {
  return {
    orderNumber: this.orderNumber,
    status: this.status,
    statusAr: ORDER_STATUS_AR[this.status] || this.status,
    createdAt: this.createdAt,
    items: this.items.map((i) => ({ sku: i.sku, name: i.name, price: i.price, qty: i.qty, size: i.size, color: i.color })),
    subtotal: this.subtotal,
    discount: this.discount,
    shippingCost: this.shippingCost,
    vat: this.vat,
    total: this.total,
    currency: this.currency,
    payment: this.payment,
    customer: { name: this.customer.name, phone: this.customer.phone, city: this.customer.city },
    timeline: this.timeline,
  };
};

orderSchema.methods.adminView = function adminView() {
  return {
    id: this._id,
    ...this.publicView(),
    customer: this.customer,
    agentId: this.agentId,
    couponCode: this.couponCode,
    shippingMethod: this.shippingMethod,
    cancelReason: this.cancelReason,
    assignmentHistory: this.assignmentHistory,
    updatedAt: this.updatedAt,
  };
};

module.exports = mongoose.model('Order', orderSchema);
module.exports.ORDER_STATUS = ORDER_STATUS;
module.exports.ORDER_STATUS_AR = ORDER_STATUS_AR;
