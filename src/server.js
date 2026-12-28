const app = require('./app');
const config = require('./config');
const { connect } = require('./db');

async function main() {
  await connect();
  console.log('[db] connected');
  app.listen(config.port, () => console.log('[api] listening on ' + config.port));
}

main().catch((err) => {
  console.error('[fatal]', err);
  process.exit(1);
});
