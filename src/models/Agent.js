const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const agentSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    phone: { type: String, default: '' },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: ['admin', 'agent'], default: 'agent', index: true },
    city: { type: String, default: '', index: true },
    active: { type: Boolean, default: true },
    telegramChatId: { type: String, default: null },
    mustChangePassword: { type: Boolean, default: false },
    lastLoginAt: { type: Date, default: null },
    stats: {
      assigned: { type: Number, default: 0 },
      delivered: { type: Number, default: 0 },
      cancelled: { type: Number, default: 0 },
    },
  },
  { timestamps: true }
);

agentSchema.methods.setPassword = async function setPassword(plain) {
  this.passwordHash = await bcrypt.hash(plain, 10);
  return this;
};

agentSchema.methods.checkPassword = function checkPassword(plain) {
  return bcrypt.compare(String(plain || ''), this.passwordHash);
};

agentSchema.methods.publicView = function publicView() {
  return {
    id: this._id,
    name: this.name,
    email: this.email,
    phone: this.phone,
    role: this.role,
    city: this.city,
    active: this.active,
    telegramLinked: Boolean(this.telegramChatId),
    stats: this.stats,
    lastLoginAt: this.lastLoginAt,
    createdAt: this.createdAt,
  };
};

module.exports = mongoose.model('Agent', agentSchema);
