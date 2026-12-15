/*
CORE FUNCTIONALITIES NEEDED -
createReservation({ userId, eventId, seatIds, lockExpiresAt, idempotencyKey }):

Imported by order.controller.js (reserveSeats).

Inside a MongoDB transaction:

Verifies the Event exists and has status === "ACTIVE" (otherwise throws ApiError(404) / ApiError(409)).

Fetches all requested Seat documents for eventId, verifying count matches seatIds.length (ApiError(404) if any seat doesn't belong to this event) and every seat has status === "AVAILABLE" (ApiError(409, ..., "SEAT_UNAVAILABLE") if any is already LOCKED or SOLD).

Atomically updates those seats (status: "LOCKED", lockedBy: userId, lockExpiresAt) via Seat.updateMany with status: "AVAILABLE" in the filter, asserting modifiedCount === seatIds.length.

Decrements Event.availableSeats by seatIds.length ($inc: { availableSeats: -seatIds.length }, guarded by availableSeats >= seatIds.length).

Calculates totalAmount from the authoritative MongoDB Seat.price values and creates the PENDING Order document (handling duplicate idempotencyKey 11000 errors gracefully).

cancelReservation({ orderId, userId = null, reason = "Reservation cancelled", targetStatus = "EXPIRED" }):

Imported by order.controller.js (releaseReservation, where userId is passed and reason: "Released by user"), and reusable by checkout.worker.js (targetStatus: "FAILED") or reaper.worker.js (targetStatus: "EXPIRED").

Inside a MongoDB transaction:

Loads the Order and checks ownership (when userId is provided) and that status is "PENDING" or "PROCESSING".

Reverts any seats still in "LOCKED" state for that order back to { status: "AVAILABLE", lockedBy: null, lockExpiresAt: null }.

Increments Event.availableSeats by the exact modifiedCount of seats actually restored (preventing counter drift if a seat was already released).

Updates the Order to targetStatus ("EXPIRED" or "FAILED") and sets failureReason: reason.

confirmReservation({ orderId, userId }) (For checkout.worker.js):

Inside a MongoDB transaction:

Transitions the Order from "PROCESSING" to "CONFIRMED".

Transitions all order seats from "LOCKED" (where lockedBy: userId) to { status: "SOLD", lockedBy: null, lockExpiresAt: null }, asserting modifiedCount === order.seatIds.length so an expired/stolen lock can never be confirmed.

expireStaleReservations({ batchSize = 100 }) (For reaper.worker.js):

Finds Seat documents with { status: "LOCKED", lockExpiresAt: { $lte: new Date() } } up to batchSize, finds their corresponding PENDING orders, and cancels/releases them transactionally so abandoned holds return to inventory even if Redis keys evicted early.
*/
import mongoose from "mongoose";
import { ApiError } from "../utils/ApiError.js";
import { Event } from "../models/event.model.js";
import { Seat } from "../models/seat.model.js";
import { Order } from "../models/order.model.js";

const ALLOWED_CANCEL_STATUSES = new Set(["EXPIRED", "FAILED"]);

const createReservation = async ({
    userId,
    eventId,
    seatIds,
    lockExpiresAt,
    idempotencyKey,
}) => {
    const session = await mongoose.startSession();
    try {
        session.startTransaction();

        const event = await Event.findById(eventId).session(session);
        if (!event) {
            throw new ApiError(404, "Event not found");
        }

        if (event.status !== "ACTIVE") {
            throw new ApiError(
                409,
                `Event is not active for booking (status: ${event.status})`,
                [],
                "",
                "EVENT_NOT_ACTIVE"
            );
        }

        const seats = await Seat.find({
            _id: { $in: seatIds },
            eventId,
        }).session(session);

        if (seats.length !== seatIds.length) {
            throw new ApiError(404, "One or more requested seats do not belong to this event");
        }

        const unavailableSeat = seats.find((seat) => seat.status !== "AVAILABLE");
        if (unavailableSeat) {
            throw new ApiError(
                409,
                `Seat ${unavailableSeat.seatNumber} is no longer available`,
                [],
                "",
                "SEAT_UNAVAILABLE"
            );
        }

        const seatUpdateResult = await Seat.updateMany(
            {
                _id: { $in: seatIds },
                eventId,
                status: "AVAILABLE",
            },
            {
                $set: {
                    status: "LOCKED",
                    lockedBy: userId,
                    lockExpiresAt,
                },
            },
            { session }
        );

        if (seatUpdateResult.modifiedCount !== seatIds.length) {
            throw new ApiError(
                409,
                "One or more seats were claimed concurrently",
                [],
                "",
                "SEAT_UNAVAILABLE"
            );
        }

        const eventUpdateResult = await Event.updateOne(
            {
                _id: eventId,
                status: "ACTIVE",
                availableSeats: { $gte: seatIds.length },
            },
            {
                $inc: { availableSeats: -seatIds.length },
            },
            { session }
        );

        if (eventUpdateResult.modifiedCount !== 1) {
            throw new ApiError(
                409,
                "Insufficient available seats for this event",
                [],
                "",
                "INSUFFICIENT_SEATS"
            );
        }

        const totalAmount = seats.reduce((sum, seat) => sum + Number(seat.price), 0);

        const [createdOrder] = await Order.create(
            [
                {
                    userId,
                    eventId,
                    seatIds,
                    totalAmount,
                    status: "PENDING",
                    idempotencyKey,
                },
            ],
            { session }
        );

        await session.commitTransaction();
        return createdOrder;
    } catch (error) {
        if (session.inTransaction()) {
            await session.abortTransaction();
        }
        if (error?.code === 11000) {
            throw new ApiError(
                409,
                "Duplicate reservation request for this idempotencyKey",
                [],
                "",
                "IDEMPOTENCY_CONFLICT"
            );
        }
        throw error;
    } finally {
        await session.endSession();
    }
};

const cancelReservation = async ({
    orderId,
    userId = null,
    reason = "Reservation cancelled",
    targetStatus = "EXPIRED",
}) => {
    const normalizedTargetStatus = String(targetStatus).trim().toUpperCase();
    if (!ALLOWED_CANCEL_STATUSES.has(normalizedTargetStatus)) {
        throw new ApiError(400, "targetStatus must be EXPIRED or FAILED");
    }

    const session = await mongoose.startSession();
    try {
        session.startTransaction();

        const order = await Order.findById(orderId).session(session);
        if (!order) {
            throw new ApiError(404, "Order not found");
        }

        if (userId && order.userId.toString() !== userId.toString()) {
            throw new ApiError(403, "You are not authorized to cancel this reservation");
        }

        if (order.status !== "PENDING" && order.status !== "PROCESSING") {
            throw new ApiError(
                409,
                `Order cannot be cancelled in ${order.status} state`,
                [],
                "",
                "INVALID_ORDER_STATUS"
            );
        }

        const seatUpdateResult = await Seat.updateMany(
            {
                _id: { $in: order.seatIds },
                eventId: order.eventId,
                status: "LOCKED",
                lockedBy: order.userId,
            },
            {
                $set: {
                    status: "AVAILABLE",
                    lockedBy: null,
                    lockExpiresAt: null,
                },
            },
            { session }
        );

        if (seatUpdateResult.modifiedCount > 0) {
            await Event.updateOne(
                { _id: order.eventId },
                { $inc: { availableSeats: seatUpdateResult.modifiedCount } },
                { session }
            );
        }

        order.status = normalizedTargetStatus;
        order.failureReason = reason;
        await order.save({ session });

        await session.commitTransaction();
        return order;
    } catch (error) {
        if (session.inTransaction()) {
            await session.abortTransaction();
        }
        throw error;
    } finally {
        await session.endSession();
    }
};

const confirmReservation = async ({ orderId, userId }) => {
    const session = await mongoose.startSession();
    try {
        session.startTransaction();

        const confirmedOrder = await Order.findOneAndUpdate(
            {
                _id: orderId,
                userId,
                status: "PROCESSING",
            },
            {
                $set: {
                    status: "CONFIRMED",
                    failureReason: null,
                },
            },
            { new: true, session }
        );

        if (!confirmedOrder) {
            throw new ApiError(
                409,
                "Order is not in PROCESSING state or unauthorized",
                [],
                "",
                "INVALID_ORDER_STATUS"
            );
        }

        const seatUpdateResult = await Seat.updateMany(
            {
                _id: { $in: confirmedOrder.seatIds },
                eventId: confirmedOrder.eventId,
                status: "LOCKED",
                lockedBy: userId,
            },
            {
                $set: {
                    status: "SOLD",
                    lockedBy: null,
                    lockExpiresAt: null,
                },
            },
            { session }
        );

        if (seatUpdateResult.modifiedCount !== confirmedOrder.seatIds.length) {
            throw new ApiError(
                409,
                "Seat locks expired or were lost before confirmation",
                [],
                "",
                "RESERVATION_EXPIRED"
            );
        }

        await session.commitTransaction();
        return confirmedOrder;
    } catch (error) {
        if (session.inTransaction()) {
            await session.abortTransaction();
        }
        throw error;
    } finally {
        await session.endSession();
    }
};

const expireStaleReservations = async ({ batchSize = 100 } = {}) => {
    const now = new Date();
    const expiredSeats = await Seat.find({
        status: "LOCKED",
        lockExpiresAt: { $lte: now },
    })
        .select("_id eventId lockedBy")
        .limit(batchSize)
        .lean();

    if (expiredSeats.length === 0) {
        return { expiredOrdersCount: 0, releasedSeatsCount: 0, releasedSeatRefs: [] };
    }

    const expiredSeatIds = expiredSeats.map((s) => s._id);
    const pendingOrders = await Order.find({
        status: "PENDING",
        seatIds: { $in: expiredSeatIds },
    })
        .select("_id userId eventId seatIds")
        .lean();

    let expiredOrdersCount = 0;
    const handledSeatIds = new Set();
    const releasedSeatRefs = [];

    for (const order of pendingOrders) {
        try {
            await cancelReservation({
                orderId: order._id,
                reason: "Reservation hold expired",
                targetStatus: "EXPIRED",
            });
            expiredOrdersCount += 1;
            releasedSeatRefs.push({
                eventId: order.eventId.toString(),
                seatIds: order.seatIds.map((id) => id.toString()),
                ownerId: order.userId.toString(),
            });
            for (const seatId of order.seatIds) {
                handledSeatIds.add(seatId.toString());
            }
        } catch (error) {
            // Skip orders already transitioned concurrently by checkout or manual release.
            if (error?.code !== "INVALID_ORDER_STATUS") {
                console.error(`Failed to expire order ${order._id}:`, error.message);
            }
        }
    }

    // Release any orphaned expired LOCKED seats that had no PENDING order.
    const orphanSeats = expiredSeats.filter((s) => !handledSeatIds.has(s._id.toString()));
    let orphanReleasedCount = 0;

    if (orphanSeats.length > 0) {
        const session = await mongoose.startSession();
        try {
            session.startTransaction();

            const orphanIds = orphanSeats.map((s) => s._id);
            const seatsByEvent = new Map();

            for (const seat of orphanSeats) {
                const evId = seat.eventId.toString();
                const list = seatsByEvent.get(evId) || [];
                list.push(seat);
                seatsByEvent.set(evId, list);
            }

            const seatResult = await Seat.updateMany(
                {
                    _id: { $in: orphanIds },
                    status: "LOCKED",
                    lockExpiresAt: { $lte: now },
                },
                {
                    $set: {
                        status: "AVAILABLE",
                        lockedBy: null,
                        lockExpiresAt: null,
                    },
                },
                { session }
            );

            orphanReleasedCount = seatResult.modifiedCount;

            if (orphanReleasedCount > 0) {
                for (const [evId, evSeats] of seatsByEvent.entries()) {
                    await Event.updateOne(
                        { _id: evId },
                        { $inc: { availableSeats: evSeats.length } },
                        { session }
                    );
                }
            }

            await session.commitTransaction();
        } catch (error) {
            if (session.inTransaction()) {
                await session.abortTransaction();
            }
            console.error("Failed to release orphaned expired seats:", error.message);
        } finally {
            await session.endSession();
        }
    }

    return {
        expiredOrdersCount,
        releasedSeatsCount: handledSeatIds.size + orphanReleasedCount,
        releasedSeatRefs,
    };
};

export {
    createReservation,
    cancelReservation,
    confirmReservation,
    expireStaleReservations,
};
