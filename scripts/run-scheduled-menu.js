require('dotenv').config({ path: '.env.local' });
require('dotenv').config();

const app = require('../server');
const db = require('../database/database');

async function main() {
  try {
    await app.locals.databaseReady;
    await app.locals.runScheduledMenuIfDue({ throwOnError: true });
  } finally {
    await db.close();
  }
}

main().catch(error => {
  console.error('Scheduled menu job failed:', error.message);
  process.exitCode = 1;
});
