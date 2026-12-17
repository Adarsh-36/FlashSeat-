import Redis from "ioredis";

const REDIS_URL = process.env.REDIS_URL || "redis://127.0.0.1:6379";

const defaultRetryStrategy = (times) => Math.min(times * 100, 3000);

const attachRedisListeners = (client, label = "Redis") => {
    client.on("ready", () => {
        console.log(`${label} connected !!`);
    });

    client.on("error", (err) => {
        console.error(`${label} error:`, err.message);
    });

    client.on("reconnecting", (delay) => {
        console.warn(`${label} reconnecting in ${delay}ms...`);
    });

    return client;
};

/**
 * Creates a dedicated ioredis client.
 * Uses `maxRetriesPerRequest: null` and `enableReadyCheck: false` by default
 * so it can be safely passed to BullMQ Queue, Worker, and QueueEvents instances.
 *
 * @param {import("ioredis").RedisOptions} [options]
 * @param {string} [label]
 * @returns {Redis}
 */
const createRedisConnection = (options = {}, label = "Redis(BullMQ)") => {
    const client = new Redis(REDIS_URL, {
        maxRetriesPerRequest: null,
        enableReadyCheck: false,
        keepAlive: 10000,
        connectTimeout: 15000,
        retryStrategy: defaultRetryStrategy,
        ...options,
    });

    return attachRedisListeners(client, label);
};

/**
 * Shared ioredis client for non-blocking app operations
 * (seat lock Lua scripts, idempotency cache, healthchecks).
 * Uses `maxRetriesPerRequest: 3` so API requests fail fast if Redis is down.
 */
const redis = attachRedisListeners(
    new Redis(REDIS_URL, {
        maxRetriesPerRequest: 3,
        enableReadyCheck: true,
        keepAlive: 10000,
        connectTimeout: 15000,
        retryStrategy: defaultRetryStrategy,
    }),
    "Redis"
);

/**
 * Verifies Redis connectivity at startup (mirrors connectDB).
 * @returns {Promise<string>}
 */
const connectRedis = async () => {
    const pong = await redis.ping();
    if (pong !== "PONG") {
        throw new Error(`Unexpected Redis ping response: ${pong}`);
    }
    return pong;
};

/**
 * Gracefully closes the shared Redis connection.
 * @returns {Promise<void>}
 */
const closeRedis = async () => {
    if (redis.status !== "end") {
        await redis.quit();
    }
};

export { redis, createRedisConnection, connectRedis, closeRedis };
export default redis;
