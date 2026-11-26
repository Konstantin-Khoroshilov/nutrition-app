
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');

const databasePath = process.env.DB_PATH ||
  path.join(__dirname, 'database', 'nutrition.db');

const databaseFolder = path.dirname(databasePath);

if (!fs.existsSync(databaseFolder)) {
  fs.mkdirSync(databaseFolder, { recursive: true });
}

const db = new DatabaseSync(databasePath);

db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
  CREATE TABLE IF NOT EXISTS menus (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    source TEXT NOT NULL,
    created_at TEXT NOT NULL,
    recognized_at TEXT,
    recognition_date TEXT
  );
`);

const menuColumns = db.prepare('PRAGMA table_info(menus)').all();

if (!menuColumns.some(column => column.name === 'recognized_at')) {
  db.exec('ALTER TABLE menus ADD COLUMN recognized_at TEXT');
}

if (!menuColumns.some(column => column.name === 'recognition_date')) {
  db.exec('ALTER TABLE menus ADD COLUMN recognition_date TEXT');
}

db.exec(`
  UPDATE menus
  SET recognition_date = substr(recognized_at, 1, 10)
  WHERE recognition_date IS NULL AND recognized_at IS NOT NULL
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS menu_dishes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    menu_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    portion_weight_g REAL,
    calories REAL,
    protein REAL,
    fat REAL,
    carbs REAL,
    nutrition_status TEXT NOT NULL,
    missing_fields TEXT NOT NULL DEFAULT '[]',
    FOREIGN KEY (menu_id) REFERENCES menus(id) ON DELETE CASCADE
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS dish_nutrition_corrections (
    normalized_name TEXT NOT NULL,
    portion_weight_g REAL NOT NULL,
    calories REAL,
    protein REAL,
    fat REAL,
    carbs REAL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (normalized_name, portion_weight_g)
  );
`);

// Текущие цели пользователя
db.exec(`
  CREATE TABLE IF NOT EXISTS goals (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    calories REAL NOT NULL,
    protein REAL NOT NULL,
    fat REAL NOT NULL,
    carbs REAL NOT NULL,
    updated_at TEXT NOT NULL
  );
`);

// Цели, сохранённые для конкретного дня
db.exec(`
  CREATE TABLE IF NOT EXISTS daily_goals (
    diary_date TEXT PRIMARY KEY,
    calories REAL NOT NULL,
    protein REAL NOT NULL,
    fat REAL NOT NULL,
    carbs REAL NOT NULL
  );
`);

// Записи дневника питания
db.exec(`
  CREATE TABLE IF NOT EXISTS diary_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    diary_date TEXT NOT NULL,
    meal_type TEXT NOT NULL,
    dish_name TEXT NOT NULL,
    portion_weight_g REAL NOT NULL,
    calories REAL,
    protein REAL,
    fat REAL,
    carbs REAL,
    missing_fields TEXT,
    nutrition_status TEXT NOT NULL DEFAULT 'complete',
    created_at TEXT NOT NULL
  );
`);

const diaryEntryColumns = db.prepare('PRAGMA table_info(diary_entries)').all();

if (!diaryEntryColumns.some(column => column.name === 'meal_plan_date')) {
  db.exec('ALTER TABLE diary_entries ADD COLUMN meal_plan_date TEXT');
}

db.exec(`
  CREATE TABLE IF NOT EXISTS daily_meal_plans (
    diary_date TEXT PRIMARY KEY,
    menu_ids TEXT NOT NULL,
    plan_data TEXT NOT NULL,
    selected_plan_id INTEGER,
    created_at TEXT NOT NULL
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS menu_schedule (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    enabled INTEGER NOT NULL DEFAULT 0,
    name TEXT NOT NULL DEFAULT 'Меню по расписанию',
    url TEXT NOT NULL DEFAULT '',
    frequency TEXT NOT NULL DEFAULT 'daily',
    weekdays TEXT NOT NULL DEFAULT '[]',
    run_time TEXT NOT NULL DEFAULT '06:00',
    time_zone TEXT NOT NULL DEFAULT 'UTC',
    last_run_date TEXT,
    last_run_status TEXT,
    last_run_error TEXT,
    last_run_at TEXT,
    last_run_attempts TEXT NOT NULL DEFAULT '[]',
    error_dismissed INTEGER NOT NULL DEFAULT 0
  );
`);

const scheduleColumns = db.prepare(
  'PRAGMA table_info(menu_schedule)'
).all();

if (!scheduleColumns.some(column => column.name === 'last_run_attempts')) {
  db.exec(`
    ALTER TABLE menu_schedule
    ADD COLUMN last_run_attempts TEXT NOT NULL DEFAULT '[]'
  `);
}

if (!scheduleColumns.some(column => column.name === 'error_dismissed')) {
  db.exec(`
    ALTER TABLE menu_schedule
    ADD COLUMN error_dismissed INTEGER NOT NULL DEFAULT 0
  `);
}

db.prepare(`
  INSERT OR IGNORE INTO menu_schedule (id)
  VALUES (1)
`).run();

module.exports = db;
