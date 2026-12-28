require('dotenv').config();
const { connect, disconnect } = require('../db');
const { seedAll } = require('./index');

async function run() {
  await connect();
  await seedAll();
  await disconnect();
}

run().catch((err) => {
  console.error('[seed] failed', err);
  process.exit(1);
});
