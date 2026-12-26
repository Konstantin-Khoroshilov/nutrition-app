require('dotenv').config({ path: '.env.local' });
require('dotenv').config();

const { Pool, types } = require('pg');
const { AsyncLocalStorage } = require('node:async_hooks');
const fs = require('node:fs');
const path = require('node:path');

types.setTypeParser(20, value => Number(value));

if (!process.env.DATABASE_URL) {
  throw new Error('Не задана переменная окружения DATABASE_URL');
}

const databaseUrl = new URL(process.env.DATABASE_URL);

if (['prefer', 'require', 'verify-ca'].includes(
  databaseUrl.searchParams.get('sslmode')
)) {
  databaseUrl.searchParams.set('sslmode', 'verify-full');
}

const pool = new Pool({
  connectionString: databaseUrl.toString(),
  max: Number(process.env.DB_POOL_MAX || 5),
  idleTimeoutMillis: 10000,
  connectionTimeoutMillis: 10000
});
const transactionStorage = new AsyncLocalStorage();

function toPostgresPlaceholders(sql) {
  let parameterIndex = 0;
  let inSingleQuote = false;
  let inDoubleQuote = false;
  let result = '';

  for (let index = 0; index < sql.length; index += 1) {
    const character = sql[index];

    if (character === "'" && !inDoubleQuote) {
      if (inSingleQuote && sql[index + 1] === "'") {
        result += "''";
        index += 1;
        continue;
      }
      inSingleQuote = !inSingleQuote;
    } else if (character === '"' && !inSingleQuote) {
      if (inDoubleQuote && sql[index + 1] === '"') {
        result += '""';
        index += 1;
        continue;
      }
      inDoubleQuote = !inDoubleQuote;
    } else if (character === '?' && !inSingleQuote && !inDoubleQuote) {
      parameterIndex += 1;
      result += `$${parameterIndex}`;
      continue;
    }

    result += character;
  }

  return result;
}

async function query(sql, params = []) {
  const client = transactionStorage.getStore();
  return client
    ? client.query(toPostgresPlaceholders(sql), params)
    : pool.query(toPostgresPlaceholders(sql), params);
}

const db = {
  prepare(sql) {
    return {
      async all(...params) {
        const result = await query(sql, params);
        return result.rows;
      },
      async get(...params) {
        const result = await query(sql, params);
        return result.rows[0];
      },
      async run(...params) {
        const result = await query(sql, params);
        return {
          changes: result.rowCount,
          lastInsertRowid: result.rows[0]?.id
        };
      }
    };
  },

  async exec(sql) {
    await query(sql);
  },

  async transaction(callback) {
    const client = await pool.connect();

    try {
      await client.query('BEGIN');
      const result = await transactionStorage.run(client, callback);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  },

  async initialize() {
    const client = await pool.connect();

    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(472950113)');
      await client.query(`
        CREATE TABLE IF NOT EXISTS app_schema_migrations (
          version TEXT PRIMARY KEY,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
      `);

      const version = '001_initial_schema.sql';
      const applied = await client.query(
        'SELECT 1 FROM app_schema_migrations WHERE version = $1',
        [version]
      );

      if (applied.rowCount === 0) {
        const migration = fs.readFileSync(
          path.join(__dirname, 'migrations', version),
          'utf8'
        );
        await client.query(migration);
        await client.query(
          'INSERT INTO app_schema_migrations (version) VALUES ($1)',
          [version]
        );
      }

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  },

  async close() {
    await pool.end();
  }
};

pool.on('error', error => {
  console.error('Ошибка соединения с PostgreSQL:', error);
});

module.exports = db;
