/**
 * Atomic Redis Lua scripts for FlashSeat's time-bound, concurrency-safe seat reservations.
 *
 * Compatible with both `ioredis` (`redis.eval(script, numKeys, ...keys, ...args)`)
 * and `node-redis` (`redis.eval(script, { keys, arguments })`).
 */

/**
 * Builds the canonical Redis key for a seat lock.
 * @param {string} eventId
 * @param {string} seatId
 * @returns {string}
 */
const seatLockKey = (eventId, seatId) => `seat:lock:${eventId}:${seatId}`;

/**
 * Atomically acquires locks for all requested seats (all-or-nothing).
 * Prevents partial holds / deadlocks when concurrent users request overlapping seats.
 *
 * KEYS: seat lock keys [seat:lock:<eventId>:<seatId>, ...]
 * ARGV[1]: lock owner token (e.g., reservationId or userId)
 * ARGV[2]: TTL in seconds (positive integer)
 *
 * Returns: 1 if all seats were locked, 0 if any seat is already locked by another owner.
 */
const ACQUIRE_SEAT_LOCKS = `
local owner = ARGV[1]
local ttl = tonumber(ARGV[2])

if not owner or not ttl or ttl <= 0 then
    return redis.error_reply("ERR invalid owner or ttl")
end

for i = 1, #KEYS do
    local current = redis.call("GET", KEYS[i])
    if current and current ~= owner then
        return 0
    end
end

for i = 1, #KEYS do
    redis.call("SET", KEYS[i], owner, "EX", ttl)
end

return 1
`;

/**
 * Atomically verifies that all seats are still locked by the expected owner.
 *
 * KEYS: seat lock keys
 * ARGV[1]: lock owner token
 *
 * Returns: 1 if all keys exist and match owner, 0 otherwise.
 */
const VERIFY_SEAT_LOCKS = `
local owner = ARGV[1]

for i = 1, #KEYS do
    if redis.call("GET", KEYS[i]) ~= owner then
        return 0
    end
end

return 1
`;

/**
 * Atomically extends the TTL of all seat locks only if every seat is still owned by the caller.
 * Useful when transitioning from reservation hold into checkout/payment processing.
 *
 * KEYS: seat lock keys
 * ARGV[1]: lock owner token
 * ARGV[2]: new TTL in seconds (positive integer)
 *
 * Returns: 1 if all locks were extended, 0 if any lock expired or is owned by someone else.
 */
const EXTEND_SEAT_LOCKS = `
local owner = ARGV[1]
local ttl = tonumber(ARGV[2])

if not owner or not ttl or ttl <= 0 then
    return redis.error_reply("ERR invalid owner or ttl")
end

for i = 1, #KEYS do
    if redis.call("GET", KEYS[i]) ~= owner then
        return 0
    end
end

for i = 1, #KEYS do
    redis.call("EXPIRE", KEYS[i], ttl)
end

return 1
`;

/**
 * Atomically releases seat locks only if they are still owned by the caller.
 * Prevents an expired reservation from deleting another user's newly acquired lock.
 *
 * KEYS: seat lock keys
 * ARGV[1]: lock owner token
 *
 * Returns: number of locks deleted.
 */
const RELEASE_SEAT_LOCKS = `
local owner = ARGV[1]
local released = 0

for i = 1, #KEYS do
    if redis.call("GET", KEYS[i]) == owner then
        released = released + redis.call("DEL", KEYS[i])
    end
end

return released
`;

export {
    seatLockKey,
    ACQUIRE_SEAT_LOCKS,
    VERIFY_SEAT_LOCKS,
    EXTEND_SEAT_LOCKS,
    RELEASE_SEAT_LOCKS,
};
