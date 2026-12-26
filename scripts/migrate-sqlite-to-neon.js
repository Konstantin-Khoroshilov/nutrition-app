require('dotenv').config({ path: '.env.local' });
require('dotenv').config();

const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const db = require('../database/database');

const tables = [
  'menus',
  'menu_dishes',
  'dish_nutrition_corrections',
  'goals',
  'daily_goals',
  'diary_entries',
  'daily_meal_plans',
  'menu_schedule'
];
const identityTables = ['menus', 'menu_dishes', 'diary_entries'];

async function main() {
  const sqlitePath = process.env.SQLITE_PATH ||
    path.join(__dirname, '..', 'database', 'database', 'nutrition.db');
  const sqlite = new DatabaseSync(sqlitePath, { readOnly: true });

  try {
    await db.initialize();

    const targetCounts = await Promise.all(tables.map(async table => {
      const { count } = await db.prepare(
        `SELECT COUNT(*) AS count FROM "${table}"`
      ).get();
      return [table, Number(count)];
    }));

    for (const [table, count] of targetCounts) {
      if (count > (table === 'menu_schedule' ? 1 : 0)) {
        throw new Error(
          `Neon target table "${table}" is not empty; refusing to overwrite data.`
        );
      }
    }

    const sourceRows = new Map(
      tables.map(table => [table, sqlite.prepare(`SELECT * FROM "${table}"`).all()])
    );

    await db.transaction(async () => {
      for (const table of tables) {
        if (table === 'menu_schedule') {
          continue;
        }

        for (const row of sourceRows.get(table)) {
          const columns = Object.keys(row);
          const columnList = columns.map(column => `"${column}"`).join(', ');
          const placeholders = columns.map(() => '?').join(', ');
          await db.prepare(
            `INSERT INTO "${table}" (${columnList}) VALUES (${placeholders})`
          ).run(...Object.values(row));
        }
      }

      const scheduleRows = sourceRows.get('menu_schedule');

      if (scheduleRows.length > 0) {
        const [schedule] = scheduleRows;
        const columns = Object.keys(schedule);
        const assignments = columns
          .filter(column => column !== 'id')
          .map(column => `"${column}" = ?`)
          .join(', ');
        await db.prepare(
          `UPDATE menu_schedule SET ${assignments} WHERE id = ?`
        ).run(...columns.filter(column => column !== 'id').map(column => schedule[column]), schedule.id);
      }

      for (const table of identityTables) {
        await db.prepare(`
          SELECT setval(
            pg_get_serial_sequence('${table}', 'id'),
            COALESCE(MAX(id), 1),
            MAX(id) IS NOT NULL
          )
          FROM "${table}"
        `).get();
      }
    });

    for (const table of tables) {
      const expected = sourceRows.get(table).length;
      const { count } = await db.prepare(
        `SELECT COUNT(*) AS count FROM "${table}"`
      ).get();
      const actual = Number(count);

      if (actual !== expected) {
        throw new Error(
          `Row count mismatch for "${table}": expected ${expected}, found ${actual}.`
        );
      }

      console.log(`${table}: ${actual} rows migrated`);
    }
  } finally {
    sqlite.close();
    await db.close();
  }
}

main().catch(error => {
  console.error('SQLite to Neon migration failed:', error.message);
  process.exitCode = 1;
});
