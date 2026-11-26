const MIN_REQUEST_INTERVAL_MS = 6000;
const MAX_ATTEMPTS = 3;
const RETRY_DELAYS_MS = [2500, 7000];

function wait(milliseconds) {
    return new Promise(resolve => setTimeout(resolve, milliseconds));
}

function isRetryable(error) {
    if (error?.retryable === true) {
        return true;
    }

    const status = Number(error?.status || error?.statusCode);

    if (status) {
        return status === 429 || status >= 500;
    }

    return !error?.status && !error?.statusCode;
}

function createGeminiRequestRunner({
    minimumIntervalMs = MIN_REQUEST_INTERVAL_MS,
    maxAttempts = MAX_ATTEMPTS,
    retryDelaysMs = RETRY_DELAYS_MS,
    pause = wait
} = {}) {
    let requestQueue = Promise.resolve();
    let nextRequestAt = 0;

    function queueRequest(operation) {
        const request = requestQueue.then(async () => {
            const delay = Math.max(0, nextRequestAt - Date.now());

            if (delay > 0) {
                await pause(delay);
            }

            nextRequestAt = Date.now() + minimumIntervalMs;
            return operation();
        });

        requestQueue = request.catch(() => {});
        return request;
    }

    async function withGeminiRetry(
        operation,
        onAttemptFailure,
        onAttemptSuccess
    ) {
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
            let result;

            try {
                result = await queueRequest(operation);
            } catch (error) {
                if (onAttemptFailure) {
                    await onAttemptFailure(error, attempt + 1);
                }

                if (!isRetryable(error) || attempt === maxAttempts - 1) {
                    throw error;
                }

                await pause(retryDelaysMs[attempt] || 0);
                continue;
            }

            if (attempt > 0 && onAttemptSuccess) {
                await onAttemptSuccess(attempt + 1);
            }

            return result;
        }

        throw new Error('Не удалось выполнить запрос Gemini');
    }

    return withGeminiRetry;
}

const withGeminiRetry = createGeminiRequestRunner();

module.exports = { createGeminiRequestRunner, withGeminiRetry };
