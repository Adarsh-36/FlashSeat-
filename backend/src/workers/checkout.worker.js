/*
CORE FUNCTIONALITIES NEEDED -
Core Functionalities Needed:

Dedicated BullMQ Redis Connection: Creates its own ioredis instance via createRedisConnection({}, "Redis(CheckoutWorker)") (matching BullMQ's maxRetriesPerRequest: null requirement) rather than sharing the fast-failing API redis client.

Idempotent Job Guard: Checks the Order state at the start of job execution—if the order is already "CONFIRMED", exits early so BullMQ retries never double-charge or throw state-transition errors.

Redis Lock Ownership Verification (verifySeatLocks): Calls verifySeatLocks({ eventId, seatIds, ownerId: userId }) before charging/confirming to prove the user still holds every seat lock in Redis. If any lock expired or was lost, immediately cancels the order (cancelReservation(..., targetStatus: "EXPIRED")) and throws UnrecoverableError from bullmq so BullMQ does not waste retries on an expired lock.

Payment Processing Simulation / Gateway Call: Simulates payment authorization (e.g., configurable latency + optional deterministic failure hook via env var or test flag so you can test FAILED order flows). Distinguishes between transient gateway errors (which throw a standard Error to trigger BullMQ's 3-attempt exponential backoff) and permanent payment declines (which cancel the order with targetStatus: "FAILED" and throw UnrecoverableError).

Atomic Confirmation & Lock Cleanup: Calls confirmReservation({ orderId, userId }) to transition the Order to "CONFIRMED" and all Seat documents from "LOCKED" to "SOLD" inside a MongoDB ACID transaction, then calls releaseSeatLocks({ eventId, seatIds, ownerId: userId }) to free the Redis keys.

Final-Failure Rollback Hook (worker.on("failed")) & Graceful Shutdown: If a job exhausts all 3 retry attempts (job.attemptsMade >= job.opts.attempts), marks the order "FAILED" via cancelReservation and releases its Redis locks so seats return to AVAILABLE. Exposes a shutdown helper to close the worker and its dedicated Redis connection cleanly.

KEY FUNCTIONS & EXPORTS -
simulatePaymentGateway({ orderId, userId, totalAmount, idempotencyKey }) (Internal helper)

processCheckoutJob(job) (Core BullMQ processor function)

startCheckoutWorker() (Initializes and returns the Worker instance with completed / failed / error listeners)

stopCheckoutWorker() (Gracefully closes the Worker and its dedicated Redis connection)

checkoutWorker
*/
import { Worker, UnrecoverableError } from "bullmq";
import { createRedisConnection } from "../config/redis.js";
import { CHECKOUT_QUEUE_NAME } from "../queues/checkout.queue.js";
import { Order } from "../models/order.model.js";
import { verifySeatLocks, releaseSeatLocks } from "../services/lock.services.js";
import {
    confirmReservation,
    cancelReservation,
} from "../services/reservation.services.js";

const WORKER_CONCURRENCY = Number(process.env.CHECKOUT_WORKER_CONCURRENCY) || 10;
const PAYMENT_SIM_LATENCY_MS = Number(process.env.PAYMENT_SIM_LATENCY_MS) || 50;

let checkoutWorker = null;
let checkoutWorkerConnection = null;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const simulatePaymentGateway = async ({
    orderId,
    userId,
    totalAmount,
    idempotencyKey,
}) => {
    if (PAYMENT_SIM_LATENCY_MS > 0) {
        await delay(PAYMENT_SIM_LATENCY_MS);
    }

    const forcedOutcome = (process.env.PAYMENT_FORCE_OUTCOME || "").trim().toUpperCase();

    if (
        forcedOutcome === "DECLINE" ||
        (typeof idempotencyKey === "string" && idempotencyKey.startsWith("fail_permanent_"))
    ) {
        return {
            approved: false,
            permanent: true,
            reason: "Payment declined by issuer",
        };
    }

    if (
        forcedOutcome === "TRANSIENT_ERROR" ||
        (typeof idempotencyKey === "string" && idempotencyKey.startsWith("fail_transient_"))
    ) {
        throw new Error(`Transient payment gateway timeout for order ${orderId}`);
    }

    return {
        approved: true,
        transactionId: `pay_${orderId}_${Date.now()}`,
        amount: totalAmount,
        userId,
    };
};

const processCheckoutJob = async (job) => {
    const { orderId, userId, eventId, seatIds, totalAmount, idempotencyKey } = job.data;

    // 1. Idempotent Job Guard
    const existingOrder = await Order.findById(orderId)
        .select("status userId eventId seatIds")
        .lean();

    if (!existingOrder) {
        throw new UnrecoverableError(`Order ${orderId} not found`);
    }

    if (existingOrder.status === "CONFIRMED") {
        return { orderId, status: "CONFIRMED", skipped: true };
    }

    if (existingOrder.status === "FAILED" || existingOrder.status === "EXPIRED") {
        throw new UnrecoverableError(
            `Order ${orderId} is already finalized with status ${existingOrder.status}`
        );
    }

    // 2. Verify Redis lock ownership before charging
    const hasAllLocks = await verifySeatLocks({
        eventId,
        seatIds,
        ownerId: userId,
    });

    if (!hasAllLocks) {
        await cancelReservation({
            orderId,
            userId,
            reason: "Seat reservation lock expired before payment",
            targetStatus: "EXPIRED",
        }).catch(() => {});

        await releaseSeatLocks({ eventId, seatIds, ownerId: userId }).catch(() => {});

        throw new UnrecoverableError(
            `Reservation lock expired for order ${orderId}; aborting without retry`
        );
    }

    // 3. Payment simulation / gateway authorization
    const paymentResult = await simulatePaymentGateway({
        orderId,
        userId,
        totalAmount,
        idempotencyKey,
    });

    if (!paymentResult.approved) {
        await cancelReservation({
            orderId,
            userId,
            reason: paymentResult.reason || "Payment declined",
            targetStatus: "FAILED",
        }).catch(() => {});

        await releaseSeatLocks({ eventId, seatIds, ownerId: userId }).catch(() => {});

        throw new UnrecoverableError(
            paymentResult.reason || `Payment permanently declined for order ${orderId}`
        );
    }

    // 4. Atomic MongoDB confirmation & Redis lock cleanup
    const confirmedOrder = await confirmReservation({ orderId, userId });

    await releaseSeatLocks({
        eventId,
        seatIds,
        ownerId: userId,
    }).catch((err) => {
        console.warn(`Lock cleanup warning after confirmation for ${orderId}:`, err.message);
    });

    return {
        orderId: confirmedOrder._id.toString(),
        status: confirmedOrder.status,
        transactionId: paymentResult.transactionId,
    };
};

const startCheckoutWorker = () => {
    if (checkoutWorker) {
        return checkoutWorker;
    }

    checkoutWorkerConnection = createRedisConnection({}, "Redis(CheckoutWorker)");

    checkoutWorker = new Worker(CHECKOUT_QUEUE_NAME, processCheckoutJob, {
        connection: checkoutWorkerConnection,
        concurrency: WORKER_CONCURRENCY,
    });

    checkoutWorker.on("completed", (job, result) => {
        console.log(`Checkout job ${job.id} completed:`, result);
    });

    checkoutWorker.on("failed", async (job, err) => {
        console.error(
            `Checkout job ${job?.id} failed (attempt ${job?.attemptsMade}):`,
            err.message
        );

        if (!job?.data) {
            return;
        }

        const maxAttempts = job.opts?.attempts ?? 1;
        const exhaustedRetries =
            !(err instanceof UnrecoverableError) && job.attemptsMade >= maxAttempts;

        if (exhaustedRetries) {
            const { orderId, userId, eventId, seatIds } = job.data;

            await cancelReservation({
                orderId,
                userId,
                reason: `Checkout failed after ${job.attemptsMade} attempts: ${err.message}`,
                targetStatus: "FAILED",
            }).catch((cancelErr) => {
                console.error(
                    `Failed to rollback order ${orderId} after retry exhaustion:`,
                    cancelErr.message
                );
            });

            await releaseSeatLocks({
                eventId,
                seatIds,
                ownerId: userId,
            }).catch(() => {});
        }
    });

    checkoutWorker.on("error", (err) => {
        console.error("CheckoutWorker error:", err.message);
    });

    return checkoutWorker;
};

const stopCheckoutWorker = async () => {
    if (checkoutWorker) {
        await checkoutWorker.close();
        checkoutWorker = null;
    }

    if (checkoutWorkerConnection && checkoutWorkerConnection.status !== "end") {
        await checkoutWorkerConnection.quit();
        checkoutWorkerConnection = null;
    }
};

export {
    simulatePaymentGateway,
    processCheckoutJob,
    startCheckoutWorker,
    stopCheckoutWorker,
    checkoutWorker,
};
