const test = require('node:test');
const assert = require('node:assert/strict');
const { createGeminiRequestRunner } = require('./geminiRequest');

function createImmediateRunner() {
    return createGeminiRequestRunner({
        minimumIntervalMs: 0,
        retryDelaysMs: [0, 0],
        pause: async () => {}
    });
}

test('retries malformed or overloaded Gemini responses up to success', async () => {
    const request = createImmediateRunner();
    let attempts = 0;
    const failures = [];
    const successfulRetries = [];

    const result = await request(
        async () => {
            attempts++;

            if (attempts < 3) {
                const error = new Error('Temporary Gemini failure');
                error.retryable = true;
                throw error;
            }

            return 'valid response';
        },
        (error, attemptNumber) => {
            failures.push({
                message: error.message,
                attemptNumber
            });
        },
        attemptNumber => successfulRetries.push(attemptNumber)
    );

    assert.equal(result, 'valid response');
    assert.equal(attempts, 3);
    assert.deepEqual(failures, [
        { message: 'Temporary Gemini failure', attemptNumber: 1 },
        { message: 'Temporary Gemini failure', attemptNumber: 2 }
    ]);
    assert.deepEqual(successfulRetries, [3]);
});

test('does not retry permanent client errors', async () => {
    const request = createImmediateRunner();
    let attempts = 0;

    await assert.rejects(request(async () => {
        attempts++;
        const error = new Error('Invalid API key');
        error.status = 400;
        throw error;
    }), /Invalid API key/);

    assert.equal(attempts, 1);
});

test('stops after the configured bounded number of attempts', async () => {
    const request = createImmediateRunner();
    let attempts = 0;
    const failedAttemptNumbers = [];

    await assert.rejects(
        request(async () => {
            attempts++;
            const error = new Error('Model overloaded');
            error.status = 503;
            throw error;
        }, (error, attemptNumber) => {
            failedAttemptNumbers.push(attemptNumber);
        }),
        /Model overloaded/
    );

    assert.equal(attempts, 3);
    assert.deepEqual(failedAttemptNumbers, [1, 2, 3]);
});
