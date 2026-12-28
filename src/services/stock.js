const Product = require('../models/Product');
const ApiError = require('../utils/ApiError');

/**
 * Atomically reserves stock for every line. Rolls back everything it reserved
 * if any line cannot be satisfied, so a failed order never eats inventory.
 */
async function reserveStock(items) {
  const done = [];
  try {
    for (const item of items) {
      const updated = await Product.findOneAndUpdate(
        {
          sku: item.sku,
          active: true,
          $expr: { $gte: [{ $subtract: ['$stock', '$reserved'] }, item.qty] },
        },
        { $inc: { reserved: item.qty } },
        { new: true }
      );
      if (!updated) {
        throw ApiError.conflict('OUT_OF_STOCK', 'الكمية المطلوبة غير متوفرة', { sku: item.sku });
      }
      done.push({ sku: item.sku, qty: item.qty });
    }
  } catch (err) {
    await releaseStock(done);
    throw err;
  }
  return done;
}

async function releaseStock(items) {
  for (const item of items) {
    await Product.updateOne({ sku: item.sku }, { $inc: { reserved: -item.qty } });
  }
}

/** delivered: the pieces left the warehouse for good */
async function settleDelivered(items) {
  for (const item of items) {
    await Product.updateOne({ sku: item.sku }, { $inc: { stock: -item.qty, reserved: -item.qty } });
  }
}

/** returned before delivery: reservation released, stock was never touched */
async function settleReturned(items) {
  for (const item of items) {
    await Product.updateOne({ sku: item.sku }, { $inc: { reserved: -item.qty } });
  }
}

/** returned after delivery: the pieces are back on the shelf, so stock goes up again */
async function restoreReturned(items) {
  for (const item of items) {
    await Product.updateOne({ sku: item.sku }, { $inc: { stock: item.qty } });
  }
}

module.exports = { reserveStock, releaseStock, settleDelivered, settleReturned, restoreReturned };
