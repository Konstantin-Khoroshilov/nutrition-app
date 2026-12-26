const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { once } = require('node:events');
const { DatabaseSync } = require('node:sqlite');

function injectModule(request, exports) {
    const filename = require.resolve(request);
    const mockedModule = new Module(filename);
    mockedModule.filename = filename;
    mockedModule.loaded = true;
    mockedModule.exports = exports;
    require.cache[filename] = mockedModule;
}

test('stores plans by date, replaces diary plans, and reuses dish corrections', async () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`
        PRAGMA foreign_keys = ON;
        CREATE TABLE menus (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            source TEXT NOT NULL,
            created_at TEXT NOT NULL,
            recognized_at TEXT,
            recognition_date TEXT
        );
        CREATE TABLE menu_dishes (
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
        CREATE TABLE dish_nutrition_corrections (
            normalized_name TEXT NOT NULL,
            portion_weight_g REAL NOT NULL,
            calories REAL,
            protein REAL,
            fat REAL,
            carbs REAL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (normalized_name, portion_weight_g)
        );
        CREATE TABLE goals (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            calories REAL NOT NULL,
            protein REAL NOT NULL,
            fat REAL NOT NULL,
            carbs REAL NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE daily_goals (
            diary_date TEXT PRIMARY KEY,
            calories REAL NOT NULL,
            protein REAL NOT NULL,
            fat REAL NOT NULL,
            carbs REAL NOT NULL
        );
        CREATE TABLE diary_entries (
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
            created_at TEXT NOT NULL,
            meal_plan_date TEXT
        );
        CREATE TABLE daily_meal_plans (
            diary_date TEXT PRIMARY KEY,
            menu_ids TEXT NOT NULL,
            plan_data TEXT NOT NULL,
            selected_plan_id INTEGER,
            created_at TEXT NOT NULL
        );
        CREATE TABLE menu_schedule (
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
        INSERT INTO menu_schedule (id) VALUES (1);
    `);
    db.prepare(`
        INSERT INTO menus (name, source, created_at)
        VALUES ('My menu', 'manual', ?)
    `).run(new Date().toISOString());
    db.transaction = async callback => {
        db.exec('BEGIN');
        try {
            const result = await callback();
            db.exec('COMMIT');
            return result;
        } catch (error) {
            db.exec('ROLLBACK');
            throw error;
        }
    };

    injectModule('./database/database', db);
    const { validateMealPlans } = require('./mealPlanner');

    injectModule('./mealPlanner', {
        generateMealPlans: async options => {
            const [breakfast, lunch, dinner] = options.dishes;

            return validateMealPlans([
                {
                    title: 'First option',
                    meals: {
                        breakfast: [{ dish_id: breakfast.id, servings: 1 }],
                        lunch: [{ dish_id: lunch.id, servings: 1 }],
                        snack: [],
                        dinner: [{ dish_id: dinner.id, servings: 1 }]
                    }
                },
                {
                    title: 'Second option',
                    meals: {
                        breakfast: [{ dish_id: lunch.id, servings: 1 }],
                        lunch: [{ dish_id: breakfast.id, servings: 1 }],
                        snack: [],
                        dinner: [{ dish_id: dinner.id, servings: 1 }]
                    }
                }
            ], options.dishes, options.goals, options.count, options.tolerancePercent);
        }
    });

    injectModule('./recognize', {
        recognizeMenuBuffer: async () => ({
            recognized_at: new Date().toISOString(),
            dishes: [{
                name: 'Oatmeal',
                portion_weight_g: 100,
                calories_per_100g: null,
                protein_per_100g: 10,
                fat_per_100g: 5,
                carbs_per_100g: 30
            }]
        })
    });

    const app = require('./server');
    await app.locals.databaseReady;
    const server = app.listen(0);
    await once(server, 'listening');
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    async function request(url, method = 'GET', body) {
        const response = await fetch(`${baseUrl}${url}`, {
            method,
            headers: body === undefined
                ? {}
                : { 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        const data = await response.json();

        assert.ok(response.ok, `${method} ${url}: ${data.error || response.status}`);
        return data;
    }

    try {
        const date = '2026-11-15';
        await request('/api/goals', 'PUT', {
            diary_date: date,
            calories: 1500,
            protein: 90,
            fat: 50,
            carbs: 160
        });

        const savedSchedule = await request('/api/menu-schedule', 'PUT', {
            enabled: true,
            name: 'Утреннее меню',
            url: 'https://example.com/menu.jpg',
            frequency: 'weekdays',
            weekdays: [1, 3, 5],
            run_time: '06:30',
            time_zone: 'Europe/Moscow'
        });
        assert.equal(savedSchedule.enabled, true);
        assert.deepEqual(savedSchedule.weekdays, [1, 3, 5]);
        assert.equal(savedSchedule.run_time, '06:30');
        assert.equal(
            (await request('/api/menu-schedule')).time_zone,
            'Europe/Moscow'
        );
        const invalidScheduleResponse = await fetch(
            `${baseUrl}/api/menu-schedule`,
            {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    enabled: true,
                    name: 'Invalid schedule',
                    url: 'https://example.com/menu.jpg',
                    frequency: 'weekdays',
                    weekdays: [],
                    run_time: '06:30',
                    time_zone: 'Europe/Moscow'
                })
            }
        );
        assert.equal(invalidScheduleResponse.status, 400);

        const failedAttempt = {
            attempt_number: 1,
            attempted_at: '2026-11-15T03:30:00.000Z',
            stage: 'recommendations',
            error: 'Gemini overloaded'
        };
        db.prepare(`
            UPDATE menu_schedule
            SET last_run_date = ?, last_run_status = 'error',
                last_run_error = ?, last_run_attempts = ?
            WHERE id = 1
        `).run(
            date,
            failedAttempt.error,
            JSON.stringify([failedAttempt])
        );
        const failedSchedule = await request('/api/menu-schedule');
        assert.deepEqual(failedSchedule.last_run_attempts, [failedAttempt]);
        assert.equal(failedSchedule.error_dismissed, false);

        const dismissedSchedule = await request(
            '/api/menu-schedule/dismiss-errors',
            'POST',
            {}
        );
        assert.equal(dismissedSchedule.error_dismissed, true);

        const clearedSchedule = await request(
            '/api/menu-schedule/clear-errors',
            'POST',
            {}
        );
        assert.equal(clearedSchedule.last_run_status, null);
        assert.deepEqual(clearedSchedule.last_run_attempts, []);
        assert.equal(clearedSchedule.error_dismissed, false);
        assert.equal(clearedSchedule.last_run_date, date);

        db.prepare(`
            UPDATE menu_schedule
            SET last_run_date = ?, last_run_status = 'error',
                last_run_error = ?, last_run_attempts = ?
            WHERE id = 1
        `).run(
            date,
            failedAttempt.error,
            JSON.stringify([failedAttempt])
        );
        const rescheduled = await request('/api/menu-schedule', 'PUT', {
            enabled: true,
            name: 'Утреннее меню',
            url: 'https://example.com/menu.jpg',
            frequency: 'weekdays',
            weekdays: [1, 3, 5],
            run_time: '07:00',
            time_zone: 'Europe/Moscow'
        });
        assert.equal(rescheduled.run_time, '07:00');
        assert.equal(rescheduled.last_run_date, null);
        assert.equal(rescheduled.last_run_status, null);
        assert.deepEqual(rescheduled.last_run_attempts, []);

        const disabledSchedule = await request(
            '/api/menu-schedule',
            'PUT',
            { enabled: false }
        );
        assert.equal(disabledSchedule.enabled, false);

        const menuId = (await request('/api/menus/manual', 'POST', {})).id;
        const dishes = [
            ['Oatmeal', 100, 300, 10, 5, 30],
            ['Rice bowl', 200, 500, 20, 10, 70],
            ['Fish plate', 180, 600, 40, 25, 20]
        ];
        let oatmealId;

        for (const [name, portion_weight_g, calories, protein, fat, carbs] of dishes) {
            const menu = await request(`/api/menus/${menuId}/dishes`, 'POST', {
                name,
                portion_weight_g,
                calories,
                protein,
                fat,
                carbs
            });

            if (name === 'Oatmeal') {
                oatmealId = menu.dishes.find(dish => dish.name === name).id;
            }
        }

        await request(`/api/menus/${menuId}/dishes/${oatmealId}`, 'PUT', {
            name: 'Oatmeal',
            portion_weight_g: 100,
            calories: 321,
            protein: 10,
            fat: 5,
            carbs: 30
        });
        await request('/api/diary/entries', 'POST', {
            diary_date: date,
            meal_type: 'snack',
            dish_name: 'Manual diary entry',
            portion_weight_g: 50,
            calories: 100,
            protein: 2,
            fat: 3,
            carbs: 15
        });

        const generated = await request('/api/meal-plans', 'POST', {
            date,
            menu_ids: [menuId]
        });
        assert.equal(generated.plans.length, 2);
        assert.equal(
            (await request(`/api/meal-plans?date=${date}`)).plan.plans.length,
            2
        );
        assert.equal(
            (await request('/api/meal-plans?date=2026-11-16')).plan,
            null
        );

        await request('/api/meal-plans/apply', 'POST', {
            date,
            plan_id: generated.plans[0].id
        });
        await request('/api/meal-plans/apply', 'POST', {
            date,
            plan_id: generated.plans[1].id
        });

        let diary = await request(`/api/diary?date=${date}`);
        assert.equal(diary.entries.length, 4);
        assert.equal(
            diary.entries.filter(entry => entry.meal_plan_date === date).length,
            3
        );
        assert.equal(
            diary.entries.filter(entry => entry.dish_name === 'Manual diary entry').length,
            1
        );
        assert.equal(
            (await request(`/api/meal-plans?date=${date}`)).plan.selected_plan_id,
            generated.plans[1].id
        );

        await request('/api/diary/entries', 'POST', {
            diary_date: '2026-11-16',
            meal_type: 'breakfast',
            dish_name: 'Other day entry',
            portion_weight_g: 50,
            calories: 100,
            protein: 2,
            fat: 3,
            carbs: 15
        });
        const cleared = await request(
            `/api/diary?date=${date}`,
            'DELETE'
        );
        assert.equal(cleared.deleted_entries, 4);
        assert.equal((await request(`/api/diary?date=${date}`)).entries.length, 0);
        assert.equal(
            (await request(`/api/meal-plans?date=${date}`)).plan.selected_plan_id,
            null
        );
        assert.equal(
            (await request('/api/diary?date=2026-11-16')).entries.length,
            1
        );

        await request(`/api/menus/${menuId}/dishes/${oatmealId}`, 'PUT', {
            name: 'Oatmeal',
            portion_weight_g: 100,
            calories: 321,
            protein: 10,
            fat: 5,
            carbs: 30
        });
        assert.equal((await request(`/api/meal-plans?date=${date}`)).plan, null);

        const recognized = await request('/api/menus/recognize', 'POST', {
            name: 'Recognized menu',
            imageData: 'data:image/png;base64,QQ==',
            recognition_date: date
        });
        const correctedDish = recognized.dishes.find(
            dish => dish.name === 'Oatmeal'
        );
        assert.equal(correctedDish.calories, 321);
        assert.equal(correctedDish.nutrition_status, 'menu');
        assert.ok(
            (await request(`/api/menus?date=${date}`))
                .some(menu => menu.source === 'image_upload')
        );
        assert.equal(
            (await request('/api/menus?date=2026-11-16'))
                .some(menu => menu.source === 'image_upload'),
            false
        );
    } finally {
        await new Promise((resolve, reject) => {
            server.close(error => error ? reject(error) : resolve());
        });
        db.close();
    }
});
