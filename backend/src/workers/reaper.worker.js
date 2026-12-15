/*
CORE FUNCTIONALITIES NEEDED - 
Distributed Leader Lock (Multi-Instance Safety): Before running a sweep cycle, acquires a short-TTL Redis mutex (SET reaper:lock <instanceId> NX PX <lockTtlMs>) so if you run multiple Node.js backend replicas, only one instance executes the MongoDB expiration sweep per tick.

Batch Expiration Sweep (expireStaleReservations): Calls expireStaleReservations({ batchSize }) from reservation.services.js to transition expired PENDING orders to "EXPIRED", revert their LOCKED seats back to "AVAILABLE", increment Event.availableSeats, and clean up any orphaned LOCKED seats that had no matching PENDING order.

Redis Lock Synchronization (releaseSeatLocks): Iterates over releasedSeatRefs returned by expireStaleReservations and calls releaseSeatLocks({ eventId, seatIds, ownerId }) so Redis and MongoDB stay strictly aligned (preventing auditRedisAndMongoLockSync() in audit.js from flagging dangling keys).

Non-Overlapping Interval Scheduler: Uses a recursive setTimeout loop (rather than blind setInterval) with configurable REAPER_INTERVAL_MS (e.g., 10000–15000ms) so a slow MongoDB batch never causes overlapping sweep runs.

Graceful Shutdown Hook: Clears the active timer, waits for any in-flight sweep cycle to finish, and releases the reaper:lock mutex before process exit.

KEY FUNCTIONS & EXPORTS -
acquireReaperLeaderLock(instanceId, ttlMs) (Internal helper)releaseReaperLeaderLock(instanceId) (Internal helper)runReaperCycle({ batchSize } = {}) (Executes a single sweep + Redis lock cleanup pass and returns { expiredOrdersCount, releasedSeatsCount })startReaperWorker({ intervalMs, batchSize } = {}) (Starts the periodic background loop and triggers an initial sweep)stopReaperWorker() (Stops the timer and awaits completion of any active cycle)   
*/
import crypto from "node:crypto";
import { redis } from "../config/redis.js";
import { releaseSeatLocks } from "../services/lock.services.js";
import { expireStaleReservations } from "../services/reservation.services.js";

const REAPER_LOCK_KEY = "reaper:lock";
const DEFAULT_REAPER_INTERVAL_MS = Number(process.env.REAPER_INTERVAL_MS) || 15000;
const DEFAULT_REAPER_BATCH_SIZE = Number(process.env.REAPER_BATCH_SIZE) || 100;
const DEFAULT_REAPER_LOCK_TTL_MS = Number(process.env.REAPER_LOCK_TTL_MS) || 30000;
const INSTANCE_ID = `reaper_${process.pid}_${crypto.randomUUID()}`;

const RELEASE_LEADER_LOCK_SCRIPT = `
if redis.call("GET", KEYS[1]) == ARGV[1] then
    return redis.call("DEL", KEYS[1])
end
return 0
`;

let isRunning = false;
let scheduledTimer = null;
let activeCyclePromise = null;

const acquireReaperLeaderLock = async (
    instanceId = INSTANCE_ID,
    ttlMs = DEFAULT_REAPER_LOCK_TTL_MS
) => {
    const result = await redis.set(REAPER_LOCK_KEY, instanceId, "PX", ttlMs, "NX");
    return result === "OK";
};

const releaseReaperLeaderLock = async (instanceId = INSTANCE_ID) => {
    const result = await redis.eval(
        RELEASE_LEADER_LOCK_SCRIPT,
        1,
        REAPER_LOCK_KEY,
        instanceId
    );
    return Number(result) === 1;
};

const runReaperCycle = async ({ batchSize = DEFAULT_REAPER_BATCH_SIZE } = {}) => {
    let hasLock = false;

    try {
        hasLock = await acquireReaperLeaderLock(INSTANCE_ID, DEFAULT_REAPER_LOCK_TTL_MS);
        if (!hasLock) {
            return {
                skipped: true,
                expiredOrdersCount: 0,
                releasedSeatsCount: 0,
            };
        }

        const { expiredOrdersCount, releasedSeatsCount, releasedSeatRefs } =
            await expireStaleReservations({ batchSize });

        for (const ref of releasedSeatRefs) {
            await releaseSeatLocks({
                eventId: ref.eventId,
                seatIds: ref.seatIds,
                ownerId: ref.ownerId,
            }).catch((err) => {
                console.warn(
                    `Reaper failed to release Redis locks for event ${ref.eventId}:`,
                    err.message
                );
            });
        }

        if (expiredOrdersCount > 0 || releasedSeatsCount > 0) {
            console.log(
                `Reaper sweep: expired ${expiredOrdersCount} orders, released ${releasedSeatsCount} seats`
            );
        }

        return {
            expiredOrdersCount,
            releasedSeatsCount,
        };
    } finally {
        if (hasLock) {
            await releaseReaperLeaderLock(INSTANCE_ID).catch(() => {});
        }
    }
};

const scheduleNextCycle = (intervalMs, batchSize) => {
    if (!isRunning) {
        return;
    }

    scheduledTimer = setTimeout(async () => {
        if (!isRunning) {
            return;
        }

        activeCyclePromise = runReaperCycle({ batchSize }).catch((err) => {
            console.error("Reaper cycle error:", err.message);
        });

        await activeCyclePromise;
        activeCyclePromise = null;

        scheduleNextCycle(intervalMs, batchSize);
    }, intervalMs);
};

const startReaperWorker = ({
    intervalMs = DEFAULT_REAPER_INTERVAL_MS,
    batchSize = DEFAULT_REAPER_BATCH_SIZE,
} = {}) => {
    if (isRunning) {
        return;
    }

    isRunning = true;

    // Trigger an initial sweep immediately, then schedule non-overlapping ticks.
    activeCyclePromise = runReaperCycle({ batchSize })
        .catch((err) => {
            console.error("Initial reaper cycle error:", err.message);
        })
        .finally(() => {
            activeCyclePromise = null;
            scheduleNextCycle(intervalMs, batchSize);
        });
};

const stopReaperWorker = async () => {
    isRunning = false;

    if (scheduledTimer) {
        clearTimeout(scheduledTimer);
        scheduledTimer = null;
    }

    if (activeCyclePromise) {
        await activeCyclePromise;
        activeCyclePromise = null;
    }

    await releaseReaperLeaderLock(INSTANCE_ID).catch(() => {});
};

export {
    acquireReaperLeaderLock,
    releaseReaperLeaderLock,
    runReaperCycle,
    startReaperWorker,
    stopReaperWorker,
};
