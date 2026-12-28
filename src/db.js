const mongoose = require('mongoose');
const config = require('./config');

mongoose.set('strictQuery', true);

let memoryServer = null;

function wantsMemory(uri) {
  return !uri || uri === 'memory' || uri === 'in-memory';
}

/**
 * Connects to MongoDB. With MONGODB_URI unset (or 'memory') it boots an
 * in-process MongoDB so the demo runs without an external cluster; everything
 * disappears on restart. Point MONGODB_URI at Atlas and nothing else changes.
 */
async function connect(uri = config.mongoUri) {
  let target = uri;
  if (wantsMemory(uri)) {
    // eslint-disable-next-line global-require
    const { MongoMemoryServer } = require('mongodb-memory-server');
    memoryServer = await MongoMemoryServer.create({ instance: { dbName: 'd5store' } });
    target = memoryServer.getUri('d5store');
    console.log('[db] using in-memory MongoDB (demo mode, data resets on restart)');
  }
  await mongoose.connect(target, { serverSelectionTimeoutMS: 20000 });
  return mongoose.connection;
}

async function disconnect() {
  await mongoose.disconnect();
  if (memoryServer) {
    await memoryServer.stop();
    memoryServer = null;
  }
}

function isMemory() {
  return Boolean(memoryServer);
}

module.exports = { connect, disconnect, isMemory, mongoose };
