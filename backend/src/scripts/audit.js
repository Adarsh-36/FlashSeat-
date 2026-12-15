/*
CORE FUNCTIONALITIES - 
Zero Double-Booking / Oversell Invariant:

Aggregates all Order documents in CONFIRMED (or PENDING/PROCESSING) status per eventId, flattens seatIds, and verifies no seatId appears in more than one active/confirmed order.

Verifies every SOLD seat belongs to exactly one CONFIRMED order, and every CONFIRMED order's seats are all marked SOLD.

Seat Count Conservation Check:

For every Event, counts Seat documents by status (AVAILABLE, LOCKED, SOLD) and asserts:

AVAILABLE + LOCKED + SOLD === event.totalSeats

AVAILABLE === event.availableSeats

Orphaned Lock & Expired Hold Detection:

Finds any Seat still in LOCKED status whose lockExpiresAt < now (catching reaper lag) or whose seat:lock:<eventId>:<seatId> key is missing/mismatched in Redis.

Scans Redis (SCAN on seat:lock:*) to ensure no dangling Redis locks exist for seats marked AVAILABLE or SOLD in MongoDB.

Stuck Order & BullMQ Queue Audit:

Checks for Order documents stuck in PROCESSING past threshold or PENDING orders whose seats already expired.

Inspects checkoutQueue.getJobCounts() (from checkout.queue.js) to report waiting, active, completed, and failed job totals alongside CONFIRMED order counts.

Exit Code Reporting: Prints a structured pass/fail audit report and exits with process.exit(0) if all invariants pass or process.exit(1) if any discrepancy is detected.

KEY FUNCTIONS & EXPORTS -
auditDoubleBookings()

auditEventSeatCounts()

auditRedisAndMongoLockSync()

auditOrdersAndQueueHealth()

runAudit() (main entrypoint)
*/
import "dotenv/config";
import { pathToFileURL } from "node:url";
import mongoose from "mongoose";
import connectDB from "../config/db.js";
import { redis, connectRedis, closeRedis } from "../config/redis.js";
import { seatLockKey } from "../utils/luaScripts.js";
import { checkoutQueue, closeCheckoutQueue } from "../queues/checkout.queue.js";
import { Event } from "../models/event.model.js";
import { Seat } from "../models/seat.model.js";
import { Order } from "../models/order.model.js";

const STUCK_PROCESSING_THRESHOLD_MS =
    Number(process.env.STUCK_PROCESSING_THRESHOLD_MS) || 5 * 60 * 1000;

const auditDoubleBookings = async () => {
    const activeOrders = await Order.find({
        status: { $in: ["PENDING", "PROCESSING", "CONFIRMED"] },
    })
        .select("_id eventId seatIds status")
        .lean();

    const seatClaimMap = new Map();
    const duplicateSeatClaims = [];

    for (const order of activeOrders) {
        for (const rawSeatId of order.seatIds) {
            const seatId = rawSeatId.toString();
            if (seatClaimMap.has(seatId)) {
                duplicateSeatClaims.push({
                    seatId,
                    firstOrderId: seatClaimMap.get(seatId).orderId,
                    secondOrderId: order._id.toString(),
                });
            } else {
                seatClaimMap.set(seatId, {
                    orderId: order._id.toString(),
                    status: order.status,
                });
            }
        }
    }

    const confirmedOrders = activeOrders.filter((o) => o.status === "CONFIRMED");
    const confirmedSeatToOrders = new Map();
    for (const order of confirmedOrders) {
        for (const rawSeatId of order.seatIds) {
            const seatId = rawSeatId.toString();
            const list = confirmedSeatToOrders.get(seatId) || [];
            list.push(order._id.toString());
            confirmedSeatToOrders.set(seatId, list);
        }
    }

    const soldSeats = await Seat.find({ status: "SOLD" }).select("_id").lean();
    const soldSeatIds = new Set(soldSeats.map((s) => s._id.toString()));

    const soldWithoutConfirmedOrder = [];
    for (const seatId of soldSeatIds) {
        const owners = confirmedSeatToOrders.get(seatId) || [];
        if (owners.length !== 1) {
            soldWithoutConfirmedOrder.push({ seatId, confirmedOrderCount: owners.length });
        }
    }

    const confirmedSeatNotSold = [];
    for (const [seatId, orderIds] of confirmedSeatToOrders.entries()) {
        if (!soldSeatIds.has(seatId)) {
            confirmedSeatNotSold.push({ seatId, orderIds });
        }
    }

    const passed =
        duplicateSeatClaims.length === 0 &&
        soldWithoutConfirmedOrder.length === 0 &&
        confirmedSeatNotSold.length === 0;

    return {
        passed,
        activeOrdersChecked: activeOrders.length,
        confirmedOrdersChecked: confirmedOrders.length,
        soldSeatsChecked: soldSeats.length,
        duplicateSeatClaims,
        soldWithoutConfirmedOrder,
        confirmedSeatNotSold,
    };
};

const auditEventSeatCounts = async () => {
    const [events, seatCounts] = await Promise.all([
        Event.find({}).select("_id title totalSeats availableSeats").lean(),
        Seat.aggregate([
            {
                $group: {
                    _id: { eventId: "$eventId", status: "$status" },
                    count: { $sum: 1 },
                },
            },
        ]),
    ]);

    const countsByEvent = new Map();
    for (const row of seatCounts) {
        const eventId = row._id.eventId.toString();
        const entry = countsByEvent.get(eventId) || {
            AVAILABLE: 0,
            LOCKED: 0,
            SOLD: 0,
        };
        entry[row._id.status] = row.count;
        countsByEvent.set(eventId, entry);
    }

    const discrepancies = [];
    for (const event of events) {
        const eventId = event._id.toString();
        const counts = countsByEvent.get(eventId) || {
            AVAILABLE: 0,
            LOCKED: 0,
            SOLD: 0,
        };
        const sumSeats = counts.AVAILABLE + counts.LOCKED + counts.SOLD;

        if (sumSeats !== event.totalSeats || counts.AVAILABLE !== event.availableSeats) {
            discrepancies.push({
                eventId,
                title: event.title,
                expectedTotalSeats: event.totalSeats,
                actualTotalSeats: sumSeats,
                expectedAvailableSeats: event.availableSeats,
                actualAvailableSeats: counts.AVAILABLE,
                breakdown: counts,
            });
        }
    }

    return {
        passed: discrepancies.length === 0,
        eventsChecked: events.length,
        discrepancies,
    };
};

const auditRedisAndMongoLockSync = async () => {
    const now = new Date();
    const lockedSeats = await Seat.find({ status: "LOCKED" })
        .select("_id eventId lockedBy lockExpiresAt")
        .lean();

    const expiredMongoLocks = [];
    const missingOrMismatchedRedisLocks = [];
    const lockedSeatKeySet = new Set();

    if (lockedSeats.length > 0) {
        const keys = lockedSeats.map((s) =>
            seatLockKey(s.eventId.toString(), s._id.toString())
        );
        const redisValues = await redis.mget(...keys);

        for (let i = 0; i < lockedSeats.length; i++) {
            const seat = lockedSeats[i];
            const key = keys[i];
            const redisOwner = redisValues[i];
            lockedSeatKeySet.add(key);

            if (seat.lockExpiresAt && seat.lockExpiresAt < now) {
                expiredMongoLocks.push({
                    seatId: seat._id.toString(),
                    eventId: seat.eventId.toString(),
                    lockExpiresAt: seat.lockExpiresAt,
                });
            }

            const expectedOwner = seat.lockedBy ? seat.lockedBy.toString() : null;
            if (!redisOwner || (expectedOwner && redisOwner !== expectedOwner)) {
                missingOrMismatchedRedisLocks.push({
                    seatId: seat._id.toString(),
                    key,
                    expectedOwner,
                    redisOwner,
                });
            }
        }
    }

    const danglingRedisLocks = [];
    const stream = redis.scanStream({ match: "seat:lock:*", count: 200 });
    for await (const keys of stream) {
        for (const key of keys) {
            if (!lockedSeatKeySet.has(key)) {
                danglingRedisLocks.push(key);
            }
        }
    }

    const passed =
        expiredMongoLocks.length === 0 &&
        missingOrMismatchedRedisLocks.length === 0 &&
        danglingRedisLocks.length === 0;

    return {
        passed,
        lockedSeatsChecked: lockedSeats.length,
        expiredMongoLocks,
        missingOrMismatchedRedisLocks,
        danglingRedisLocks,
    };
};

const auditOrdersAndQueueHealth = async () => {
    const now = new Date();
    const stuckCutoff = new Date(now.getTime() - STUCK_PROCESSING_THRESHOLD_MS);

    const [stuckProcessingOrders, pendingOrders, jobCounts, confirmedOrderCount] =
        await Promise.all([
            Order.find({ status: "PROCESSING", updatedAt: { $lt: stuckCutoff } })
                .select("_id eventId updatedAt")
                .lean(),
            Order.find({ status: "PENDING" }).select("_id seatIds").lean(),
            checkoutQueue.getJobCounts("waiting", "active", "completed", "failed", "delayed"),
            Order.countDocuments({ status: "CONFIRMED" }),
        ]);

    const pendingSeatIds = pendingOrders.flatMap((o) => o.seatIds);
    const expiredPendingSeats =
        pendingSeatIds.length > 0
            ? await Seat.find({
                  _id: { $in: pendingSeatIds },
                  $or: [{ status: { $ne: "LOCKED" } }, { lockExpiresAt: { $lt: now } }],
              })
                  .select("_id status lockExpiresAt")
                  .lean()
            : [];

    const passed =
        stuckProcessingOrders.length === 0 && expiredPendingSeats.length === 0;

    return {
        passed,
        stuckProcessingOrders,
        expiredPendingSeats,
        confirmedOrderCount,
        queueJobCounts: jobCounts,
    };
};

const runAudit = async () => {
    let allPassed = false;

    try {
        await connectDB();
        await connectRedis();

        const [doubleBookings, seatCounts, lockSync, ordersAndQueue] = await Promise.all([
            auditDoubleBookings(),
            auditEventSeatCounts(),
            auditRedisAndMongoLockSync(),
            auditOrdersAndQueueHealth(),
        ]);

        allPassed =
            doubleBookings.passed &&
            seatCounts.passed &&
            lockSync.passed &&
            ordersAndQueue.passed;

        const report = {
            overallStatus: allPassed ? "PASS" : "FAIL",
            timestamp: new Date().toISOString(),
            doubleBookings,
            seatCounts,
            lockSync,
            ordersAndQueue,
        };

        console.log("\n=== FlashSeat Inventory & Concurrency Audit Report ===");
        console.log(JSON.stringify(report, null, 2));

        return report;
    } finally {
        await Promise.allSettled([
            closeCheckoutQueue(),
            mongoose.connection.readyState !== 0 ? mongoose.disconnect() : Promise.resolve(),
            closeRedis(),
        ]);
        process.exitCode = allPassed ? 0 : 1;
    }
};

const isDirectExecution =
    process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
    runAudit().catch((error) => {
        console.error("Audit failed with unexpected error:", error);
        process.exitCode = 1;
    });
}

export {
    auditDoubleBookings,
    auditEventSeatCounts,
    auditRedisAndMongoLockSync,
    auditOrdersAndQueueHealth,
    runAudit,
};
