const mongoose = require('mongoose');

const EVENT_TYPES = [
  'page_view',
  'product_view',
  'add_to_cart',
  'remove_from_cart',
  'checkout_start',
  'order_placed',
  'order_cancelled',
  'order_delivered',
  'returned_after_order',
  'coupon_applied',
  'track_view',
];

const eventSchema = new mongoose.Schema(
  {
    sessionId: { type: String, required: true, index: true },
    type: { type: String, enum: EVENT_TYPES, required: true, index: true },
    sku: { type: String, default: null, index: true },
    orderId: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', default: null },
    orderNumber: { type: String, default: null },
    meta: { type: mongoose.Schema.Types.Mixed, default: {} },
    ts: { type: Date, default: Date.now, index: true },
    ip: { type: String, default: '' },
    userAgent: { type: String, default: '' },
  },
  { versionKey: false }
);

eventSchema.index({ type: 1, ts: -1 });
eventSchema.index({ sessionId: 1, ts: 1 });

const Event = mongoose.model('Event', eventSchema);
module.exports = Event;
module.exports.EVENT_TYPES = EVENT_TYPES;
