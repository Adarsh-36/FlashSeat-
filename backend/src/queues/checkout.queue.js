/*
CORE FUNCTIONALITIES NEEDED - 
Dedicated BullMQ Redis Connection: Instantiates its own Redis client via createRedisConnection({}, "Redis(CheckoutQueue)") from src/config/redis.js rather than sharing the fast-failing API redis instance (since BullMQ requires maxRetriesPerRequest: null and enableReadyCheck: false).

Queue Singleton & Default Job Options: Initializes a bullmq Queue (e.g., CHECKOUT_QUEUE_NAME = "checkout-queue") configured with production-grade retry and retention defaults:

Retries & Backoff: attempts: 3 with exponential backoff (type: "exponential", delay: 1000) so transient payment gateway or MongoDB write-conflict errors retry safely without dropping orders.

Memory Hygiene (removeOnComplete / removeOnFail): Keeps recent completed/failed jobs (e.g., removeOnComplete: { age: 3600, count: 1000 }, removeOnFail: { age: 86400, count: 5000 }) for audit/debugging without bloating Redis RAM under k6 load spikes.

BullMQ-Level Deduplication (jobId): Uses a deterministic jobId (such as checkout:${orderId} or checkout:${idempotencyKey}) when calling checkoutQueue.add(...). Even if two requests bypass middleware or retry simultaneously, BullMQ rejects duplicate active/waiting jobs with the same jobId.

Graceful Shutdown Hook: Exposes a cleanup function to drain/close the Queue (and its dedicated Redis connection) on SIGINT/SIGTERM so in-flight enqueue calls aren't severed during server restarts.

EXPORTED FUNCTIONS AND CONSTANTS - 
CHECKOUT_QUEUE_NAME & checkoutQueue (Constant & Queue Instance):

Exported so checkout.worker.js (and optionally audit.js or healthcheck.controller.js) can reference the exact same queue name and inspect queue metrics if needed.

enqueueCheckoutJob({ orderId, userId, eventId, seatIds, totalAmount, idempotencyKey }):

Already imported by order.controller.js: Matches the exact signature called inside initiateCheckout (const job = await enqueueCheckoutJob({ orderId, userId, eventId, seatIds, totalAmount, idempotencyKey })), returning the created BullMQ Job object so the controller can respond with 202 Accepted and job.id.

Validates required payload fields before pushing to Redis and adds the job (e.g., job name "process-checkout") with jobId: \checkout:${orderId}``.

getCheckoutJobStatus(jobId) (Optional helper):

Calls checkoutQueue.getJob(jobId) and returns its current BullMQ state (waiting, active, completed, failed, delayed), attempts made, and failedReason—useful if you want to enrich getOrderById or debug stuck jobs.

closeCheckoutQueue():

Calls await checkoutQueue.close() (and closes its dedicated ioredis connection) during process shutdown.
*/
import { Queue } from "bullmq";
import { createRedisConnection } from "../config/redis.js";
import { ApiError } from "../utils/ApiError.js";

const CHECKOUT_QUEUE_NAME = "checkout-queue";
const CHECKOUT_JOB_NAME = "process-checkout";

const checkoutQueueConnection = createRedisConnection({}, "Redis(CheckoutQueue)");

const checkoutQueue = new Queue(CHECKOUT_QUEUE_NAME, {
    connection: checkoutQueueConnection,
    defaultJobOptions: {
        attempts: 3,
        backoff: {
            type: "exponential",
            delay: 1000,
        },
        removeOnComplete: {
            age: 3600,
            count: 1000,
        },
        removeOnFail: {
            age: 86400,
            count: 5000,
        },
    },
});

checkoutQueue.on("error", (err) => {
    console.error("CheckoutQueue error:", err.message);
});

const enqueueCheckoutJob = async ({
    orderId,
    userId,
    eventId,
    seatIds,
    totalAmount,
    idempotencyKey,
}) => {
    if (!orderId || !userId || !eventId) {
        throw new ApiError(400, "orderId, userId, and eventId are required to enqueue checkout");
    }

    if (!Array.isArray(seatIds) || seatIds.length === 0) {
        throw new ApiError(400, "seatIds must be a non-empty array to enqueue checkout");
    }

    const numericAmount = Number(totalAmount);
    if (!Number.isFinite(numericAmount) || numericAmount < 0) {
        throw new ApiError(400, "Valid non-negative totalAmount is required");
    }

    if (typeof idempotencyKey !== "string" || idempotencyKey.trim() === "") {
        throw new ApiError(400, "idempotencyKey is required to enqueue checkout");
    }

    const jobId = `checkout:${orderId}`;

    const job = await checkoutQueue.add(
        CHECKOUT_JOB_NAME,
        {
            orderId: String(orderId),
            userId: String(userId),
            eventId: String(eventId),
            seatIds: seatIds.map((id) => String(id)),
            totalAmount: numericAmount,
            idempotencyKey: idempotencyKey.trim(),
        },
        { jobId }
    );

    return job;
};

const getCheckoutJobStatus = async (jobId) => {
    if (!jobId) {
        return null;
    }

    const job = await checkoutQueue.getJob(String(jobId));
    if (!job) {
        return null;
    }

    const state = await job.getState();

    return {
        id: job.id,
        name: job.name,
        state,
        attemptsMade: job.attemptsMade,
        failedReason: job.failedReason || null,
        timestamp: job.timestamp,
        finishedOn: job.finishedOn || null,
    };
};

const closeCheckoutQueue = async () => {
    await checkoutQueue.close();
    if (checkoutQueueConnection.status !== "end") {
        await checkoutQueueConnection.quit();
    }
};

export {
    CHECKOUT_QUEUE_NAME,
    CHECKOUT_JOB_NAME,
    checkoutQueue,
    enqueueCheckoutJob,
    getCheckoutJobStatus,
    closeCheckoutQueue,
};
