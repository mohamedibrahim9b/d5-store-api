const app = require('./app');
const config = require('./config');
const { connect, isMemory } = require('./db');
const Product = require('./models/Product');
const { seedAll } = require('./seed');

async function main() {
  await connect();
  console.log('[db] connected');

  // a fresh demo database has no products; fill it so the store and dashboard work
  const count = await Product.estimatedDocumentCount();
  if (count === 0 || isMemory()) {
    await seedAll();
  }

  app.listen(config.port, () => console.log('[api] listening on ' + config.port));

  // agents' Telegram bot (needs TELEGRAM_BOT_TOKEN)
  try {
    require('./telegram/bot').startBot();
  } catch (err) {
    console.error('[telegram] failed to start', err.message);
  }
}

main().catch((err) => {
  console.error('[fatal]', err);
  process.exit(1);
});
