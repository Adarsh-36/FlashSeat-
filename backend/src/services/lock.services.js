/*
CORE FUNCTIONALITIES NEEDED -
buildSeatLockKeys(eventId, seatIds) (Internal helper): Validates eventId and non-empty seatIds, deduplicates IDs, and maps them via seatLockKey(eventId, seatId) into seat:lock:<eventId>:<seatId>.

acquireSeatLocks({ eventId, seatIds, ownerId, ttlSeconds }):

Imported by order.controller.js (reserveSeats).

Runs redis.eval(ACQUIRE_SEAT_LOCKS, keys.length, ...keys, String(ownerId), String(ttlSeconds)) and returns true if result === 1 (all seats locked atomically), or false if 0 (any seat already held by another owner).

verifySeatLocks({ eventId, seatIds, ownerId }):

Used by checkout.worker.js right before finalizing payment/confirmation to prove the user still owns all Redis locks.

Runs redis.eval(VERIFY_SEAT_LOCKS, keys.length, ...keys, String(ownerId)) and returns result === 1.

extendSeatLocks({ eventId, seatIds, ownerId, ttlSeconds }):

Imported by order.controller.js (initiateCheckout).

Runs redis.eval(EXTEND_SEAT_LOCKS, keys.length, ...keys, String(ownerId), String(ttlSeconds)) and returns result === 1 (preventing locks from expiring mid-payment).

releaseSeatLocks({ eventId, seatIds, ownerId }):

Imported by order.controller.js (reserveSeats rollback & releaseReservation), and also used by checkout.worker.js and reaper.worker.js.

Runs redis.eval(RELEASE_SEAT_LOCKS, keys.length, ...keys, String(ownerId)) and returns the integer count of deleted keys (Number(result)).
*/
import { redis } from "../config/redis.js";
import { ApiError } from "../utils/ApiError.js";
import {
    seatLockKey,
    ACQUIRE_SEAT_LOCKS,
    VERIFY_SEAT_LOCKS,
    EXTEND_SEAT_LOCKS,
    RELEASE_SEAT_LOCKS,
} from "../utils/luaScripts.js";

const buildSeatLockKeys = (eventId, seatIds) => {
    const normalizedEventId = eventId ? String(eventId).trim() : "";
    if (!normalizedEventId) {
        throw new ApiError(400, "eventId is required for seat lock operations");
    }

    if (!Array.isArray(seatIds) || seatIds.length === 0) {
        throw new ApiError(400, "seatIds must be a non-empty array");
    }

    const uniqueSeatIds = [...new Set(seatIds.map((id) => String(id).trim()).filter(Boolean))];
    if (uniqueSeatIds.length === 0) {
        throw new ApiError(400, "seatIds must contain at least one valid seatId");
    }

    return uniqueSeatIds.map((seatId) => seatLockKey(normalizedEventId, seatId));
};

const validateOwnerId = (ownerId) => {
    const normalizedOwnerId = ownerId ? String(ownerId).trim() : "";
    if (!normalizedOwnerId) {
        throw new ApiError(400, "ownerId is required for seat lock operations");
    }
    return normalizedOwnerId;
};

const validateTtlSeconds = (ttlSeconds) => {
    const ttl = Math.floor(Number(ttlSeconds));
    if (!Number.isFinite(ttl) || ttl <= 0) {
        throw new ApiError(400, "ttlSeconds must be a positive number");
    }
    return ttl;
};

const acquireSeatLocks = async ({ eventId, seatIds, ownerId, ttlSeconds }) => {
    const keys = buildSeatLockKeys(eventId, seatIds);
    const owner = validateOwnerId(ownerId);
    const ttl = validateTtlSeconds(ttlSeconds);

    const result = await redis.eval(
        ACQUIRE_SEAT_LOCKS,
        keys.length,
        ...keys,
        owner,
        String(ttl)
    );

    return Number(result) === 1;
};

const verifySeatLocks = async ({ eventId, seatIds, ownerId }) => {
    const keys = buildSeatLockKeys(eventId, seatIds);
    const owner = validateOwnerId(ownerId);

    const result = await redis.eval(
        VERIFY_SEAT_LOCKS,
        keys.length,
        ...keys,
        owner
    );

    return Number(result) === 1;
};

const extendSeatLocks = async ({ eventId, seatIds, ownerId, ttlSeconds }) => {
    const keys = buildSeatLockKeys(eventId, seatIds);
    const owner = validateOwnerId(ownerId);
    const ttl = validateTtlSeconds(ttlSeconds);

    const result = await redis.eval(
        EXTEND_SEAT_LOCKS,
        keys.length,
        ...keys,
        owner,
        String(ttl)
    );

    return Number(result) === 1;
};

const releaseSeatLocks = async ({ eventId, seatIds, ownerId }) => {
    const keys = buildSeatLockKeys(eventId, seatIds);
    const owner = validateOwnerId(ownerId);

    const result = await redis.eval(
        RELEASE_SEAT_LOCKS,
        keys.length,
        ...keys,
        owner
    );

    return Number(result);
};

export {
    buildSeatLockKeys,
    acquireSeatLocks,
    verifySeatLocks,
    extendSeatLocks,
    releaseSeatLocks,
};
