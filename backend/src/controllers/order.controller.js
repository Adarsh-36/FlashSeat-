/*
Orchestrates your high-concurrency reservation and asynchronous BullMQ checkout lifecycle:
- reserveSeats: Calls lock.services.js (ACQUIRE_SEAT_LOCKS) to atomically lock all requested seatIds in Redis with a TTL. Calls reservation.services.js to run a MongoDB multi-document ACID transaction updating those seats (AVAILABLE -> LOCKED, setting lockedBy and lockExpiresAt), decrementing Event.availableSeats, and creating a PENDING Order. Automatically invokes RELEASE_SEAT_LOCKS if the MongoDB transaction aborts.
- initiateCheckout: Protected by idempotency.middleware.js (Idempotency-Key header). Validates order ownership and status (PENDING), calls EXTEND_SEAT_LOCKS in Redis so locks don't expire mid-payment, marks the order PROCESSING, enqueues a job onto BullMQ (checkout.queue.js), and responds immediately with 202 Accepted + jobId.
- releaseReservation: Allows a user to manually cancel a PENDING hold before TTL expiration—releasing the Redis locks (RELEASE_SEAT_LOCKS) and reverting the seats + Event.availableSeats in MongoDB.
- getOrderById: Polling endpoint for the frontend to check whether the BullMQ worker has transitioned the order from PROCESSING to CONFIRMED or FAILED.
- getUserOrders: Lists the logged-in user's booking history using your { userId: 1, createdAt: -1 } index.
*/
import crypto from "node:crypto";
import mongoose from "mongoose";
import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { Order } from "../models/order.model.js";
import {
    acquireSeatLocks,
    extendSeatLocks,
    releaseSeatLocks,
} from "../services/lock.services.js";
import {
    createReservation,
    cancelReservation,
} from "../services/reservation.services.js";
import { enqueueCheckoutJob } from "../queues/checkout.queue.js";

const RESERVATION_TTL_SECONDS = Number(process.env.SEAT_LOCK_TTL_SECONDS) || 300;
const CHECKOUT_LOCK_TTL_SECONDS = Number(process.env.CHECKOUT_LOCK_TTL_SECONDS) || 600;
const ALLOWED_ORDER_STATUSES = new Set([
    "PENDING",
    "PROCESSING",
    "CONFIRMED",
    "FAILED",
    "EXPIRED",
]);

const reserveSeats = asyncHandler(async (req, res) => {
    const userId = req.user?._id;
    if (!userId) {
        throw new ApiError(401, "Unauthorized request");
    }

    const { eventId, seatIds } = req.body || {};

    if (!mongoose.isValidObjectId(eventId)) {
        throw new ApiError(400, "Valid eventId is required");
    }

    if (!Array.isArray(seatIds) || seatIds.length === 0) {
        throw new ApiError(400, "seatIds must be a non-empty array");
    }

    const uniqueSeatIds = [...new Set(seatIds.map((id) => String(id).trim()))];
    if (uniqueSeatIds.some((id) => !mongoose.isValidObjectId(id))) {
        throw new ApiError(400, "All seatIds must be valid ObjectIds");
    }

    const headerKey = req.headers["idempotency-key"];
    const idempotencyKey =
        typeof headerKey === "string" && headerKey.trim() !== ""
            ? headerKey.trim()
            : `res_${crypto.randomUUID()}`;

    const ownerId = userId.toString();
    const lockAcquired = await acquireSeatLocks({
        eventId: String(eventId),
        seatIds: uniqueSeatIds,
        ownerId,
        ttlSeconds: RESERVATION_TTL_SECONDS,
    });

    if (!lockAcquired) {
        throw new ApiError(
            409,
            "One or more selected seats are already locked",
            [],
            "",
            "SEAT_ALREADY_LOCKED"
        );
    }

    const lockExpiresAt = new Date(Date.now() + RESERVATION_TTL_SECONDS * 1000);

    try {
        const order = await createReservation({
            userId,
            eventId,
            seatIds: uniqueSeatIds,
            lockExpiresAt,
            idempotencyKey,
        });

        return res.status(201).json(
            new ApiResponse(
                201,
                {
                    order,
                    lockExpiresAt,
                },
                "Seats reserved successfully"
            )
        );
    } catch (error) {
        // Release Redis locks immediately if the MongoDB ACID transaction aborts.
        await releaseSeatLocks({
            eventId: String(eventId),
            seatIds: uniqueSeatIds,
            ownerId,
        }).catch(() => {});

        throw error;
    }
});

const initiateCheckout = asyncHandler(async (req, res) => {
    const userId = req.user?._id;
    if (!userId) {
        throw new ApiError(401, "Unauthorized request");
    }

    const { orderId } = req.params;
    if (!mongoose.isValidObjectId(orderId)) {
        throw new ApiError(400, "Valid orderId is required");
    }

    const order = await Order.findById(orderId);
    if (!order) {
        throw new ApiError(404, "Order not found");
    }

    if (order.userId.toString() !== userId.toString()) {
        throw new ApiError(403, "You are not authorized to checkout this order");
    }

    if (order.status !== "PENDING") {
        throw new ApiError(
            409,
            `Order cannot be checked out in ${order.status} state`,
            [],
            "",
            "INVALID_ORDER_STATUS"
        );
    }

    const ownerId = userId.toString();
    const eventId = order.eventId.toString();
    const seatIds = order.seatIds.map((id) => id.toString());

    const locksExtended = await extendSeatLocks({
        eventId,
        seatIds,
        ownerId,
        ttlSeconds: CHECKOUT_LOCK_TTL_SECONDS,
    });

    if (!locksExtended) {
        throw new ApiError(
            409,
            "Reservation lock has expired. Please reserve seats again.",
            [],
            "",
            "RESERVATION_EXPIRED"
        );
    }

    const processingOrder = await Order.findOneAndUpdate(
        { _id: order._id, userId, status: "PENDING" },
        { $set: { status: "PROCESSING" } },
        { new: true }
    );

    if (!processingOrder) {
        throw new ApiError(
            409,
            "Order is already being processed or no longer pending",
            [],
            "",
            "INVALID_ORDER_STATUS"
        );
    }

    const headerKey = req.headers["idempotency-key"];
    const checkoutIdempotencyKey =
        typeof headerKey === "string" && headerKey.trim() !== ""
            ? headerKey.trim()
            : processingOrder.idempotencyKey;

    try {
        const job = await enqueueCheckoutJob({
            orderId: processingOrder._id.toString(),
            userId: ownerId,
            eventId,
            seatIds,
            totalAmount: processingOrder.totalAmount,
            idempotencyKey: checkoutIdempotencyKey,
        });

        return res.status(202).json(
            new ApiResponse(
                202,
                {
                    orderId: processingOrder._id,
                    status: processingOrder.status,
                    jobId: job.id,
                },
                "Checkout initiated and queued for processing"
            )
        );
    } catch (error) {
        // Revert status if enqueueing onto BullMQ fails so the user can retry.
        await Order.findOneAndUpdate(
            { _id: processingOrder._id, status: "PROCESSING" },
            { $set: { status: "PENDING" } }
        ).catch(() => {});

        throw error;
    }
});

const releaseReservation = asyncHandler(async (req, res) => {
    const userId = req.user?._id;
    if (!userId) {
        throw new ApiError(401, "Unauthorized request");
    }

    const { orderId } = req.params;
    if (!mongoose.isValidObjectId(orderId)) {
        throw new ApiError(400, "Valid orderId is required");
    }

    const order = await Order.findById(orderId);
    if (!order) {
        throw new ApiError(404, "Order not found");
    }

    if (order.userId.toString() !== userId.toString()) {
        throw new ApiError(403, "You are not authorized to release this reservation");
    }

    if (order.status !== "PENDING") {
        throw new ApiError(
            409,
            `Only PENDING reservations can be released (current: ${order.status})`,
            [],
            "",
            "INVALID_ORDER_STATUS"
        );
    }

    const releasedOrder = await cancelReservation({
        orderId: order._id,
        userId,
        reason: "Released by user",
    });

    await releaseSeatLocks({
        eventId: order.eventId.toString(),
        seatIds: order.seatIds.map((id) => id.toString()),
        ownerId: userId.toString(),
    });

    return res
        .status(200)
        .json(new ApiResponse(200, releasedOrder, "Reservation released successfully"));
});

const getOrderById = asyncHandler(async (req, res) => {
    const userId = req.user?._id;
    if (!userId) {
        throw new ApiError(401, "Unauthorized request");
    }

    const { orderId } = req.params;
    if (!mongoose.isValidObjectId(orderId)) {
        throw new ApiError(400, "Valid orderId is required");
    }

    const order = await Order.findById(orderId)
        .populate("eventId", "title venue eventDate status")
        .populate("seatIds", "seatNumber tier price status lockExpiresAt");

    if (!order) {
        throw new ApiError(404, "Order not found");
    }

    if (
        order.userId.toString() !== userId.toString() &&
        req.user?.role !== "ADMIN"
    ) {
        throw new ApiError(403, "You are not authorized to view this order");
    }

    return res
        .status(200)
        .json(new ApiResponse(200, order, "Order fetched successfully"));
});

const getUserOrders = asyncHandler(async (req, res) => {
    const userId = req.user?._id;
    if (!userId) {
        throw new ApiError(401, "Unauthorized request");
    }

    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 10));
    const skip = (page - 1) * limit;

    const filter = { userId };
    if (typeof req.query.status === "string" && req.query.status.trim() !== "") {
        const normalizedStatus = req.query.status.trim().toUpperCase();
        if (!ALLOWED_ORDER_STATUSES.has(normalizedStatus)) {
            throw new ApiError(400, "Invalid order status filter");
        }
        filter.status = normalizedStatus;
    }

    const [orders, total] = await Promise.all([
        Order.find(filter)
            .sort({ createdAt: -1 })
            .skip(skip)
            .limit(limit)
            .populate("eventId", "title venue eventDate")
            .populate("seatIds", "seatNumber tier price"),
        Order.countDocuments(filter),
    ]);

    return res.status(200).json(
        new ApiResponse(
            200,
            {
                orders,
                pagination: {
                    page,
                    limit,
                    total,
                    totalPages: Math.ceil(total / limit),
                },
            },
            "User orders fetched successfully"
        )
    );
});

export {
    reserveSeats,
    initiateCheckout,
    releaseReservation,
    getOrderById,
    getUserOrders,
};