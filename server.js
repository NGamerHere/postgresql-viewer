import { createApp } from './src/app.js';
import { config } from './src/config.js';
import { closeAllPools } from './src/db.js';

const app = createApp();

const server = app.listen(config.port, config.host, () => {
  console.log(`\n  Postgres Studio running at http://${config.host}:${config.port}\n`);
});

async function shutdown() {
  await closeAllPools();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
