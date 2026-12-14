/*
1.createEvent: Admin/setup endpoint that creates an Event and bulk-inserts its Seat documents (e.g., rows/tiers/prices) inside a MongoDB ACID transaction so totalSeats and availableSeats always match the generated seat count.
2.getAllEvents: Lists events (defaulting to status: "ACTIVE" sorted by eventDate to hit your { status: 1, eventDate: 1 } compound index).
3.getEventById: Fetches event metadata plus its full seat map (Seat.find({ eventId }).sort({ seatNumber: 1 })) so the React frontend can render available, locked, and sold seats.
4.updateEventStatus: Transitions an event between DRAFT, ACTIVE, and COMPLETED (useful for opening/closing a flash-sale drop window).
*/
import mongoose from "mongoose";
import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { Event } from "../models/event.model.js";
import { Seat } from "../models/seat.model.js";

const ALLOWED_EVENT_STATUSES = new Set(["DRAFT", "ACTIVE", "COMPLETED"]);
const ALLOWED_SEAT_TIERS = new Set(["VIP", "GENERAL", "BALCONY"]);

/**
 * Normalizes either an explicit `seats` array or compact `sections` definitions
 * (e.g. [{ prefix: "VIP-", count: 50, tier: "VIP", price: 2500 }]) into Seat documents.
 */
const buildSeatSpecs = ({ seats, sections }) => {
    const specs = [];

    if (Array.isArray(seats) && seats.length > 0) {
        for (const item of seats) {
            const seatNumber = typeof item?.seatNumber === "string" ? item.seatNumber.trim() : "";
            const tier = typeof item?.tier === "string" ? item.tier.trim().toUpperCase() : "";
            const price = Number(item?.price);

            if (!seatNumber || !ALLOWED_SEAT_TIERS.has(tier) || !Number.isFinite(price) || price < 0) {
                throw new ApiError(
                    400,
                    "Each seat requires a non-empty seatNumber, valid tier (VIP, GENERAL, BALCONY), and non-negative price"
                );
            }

            specs.push({ seatNumber, tier, price });
        }
    } else if (Array.isArray(sections) && sections.length > 0) {
        for (const section of sections) {
            const prefix = typeof section?.prefix === "string" ? section.prefix.trim() : "";
            const count = Number.parseInt(section?.count, 10);
            const tier = typeof section?.tier === "string" ? section.tier.trim().toUpperCase() : "";
            const price = Number(section?.price);

            if (
                !prefix ||
                !Number.isInteger(count) ||
                count <= 0 ||
                !ALLOWED_SEAT_TIERS.has(tier) ||
                !Number.isFinite(price) ||
                price < 0
            ) {
                throw new ApiError(
                    400,
                    "Each section requires prefix, positive integer count, valid tier (VIP, GENERAL, BALCONY), and non-negative price"
                );
            }

            for (let i = 1; i <= count; i++) {
                specs.push({
                    seatNumber: `${prefix}${i}`,
                    tier,
                    price,
                });
            }
        }
    } else {
        throw new ApiError(400, "Provide a non-empty seats array or sections array");
    }

    const seen = new Set();
    for (const spec of specs) {
        if (seen.has(spec.seatNumber)) {
            throw new ApiError(400, `Duplicate seatNumber detected: ${spec.seatNumber}`);
        }
        seen.add(spec.seatNumber);
    }

    return specs;
};

const createEvent = asyncHandler(async (req, res) => {
    if (req.user?.role !== "ADMIN") {
        throw new ApiError(403, "Only admins can create events");
    }

    const { title, venue, eventDate, status = "DRAFT", seats, sections } = req.body || {};

    if (
        typeof title !== "string" ||
        title.trim() === "" ||
        typeof venue !== "string" ||
        venue.trim() === ""
    ) {
        throw new ApiError(400, "Title and venue are required");
    }

    const parsedDate = new Date(eventDate);
    if (!eventDate || Number.isNaN(parsedDate.getTime())) {
        throw new ApiError(400, "Valid eventDate is required");
    }

    const normalizedStatus = typeof status === "string" ? status.trim().toUpperCase() : "DRAFT";
    if (!ALLOWED_EVENT_STATUSES.has(normalizedStatus)) {
        throw new ApiError(400, "Invalid event status (DRAFT, ACTIVE, COMPLETED)");
    }

    const seatSpecs = buildSeatSpecs({ seats, sections });
    const totalSeats = seatSpecs.length;

    const session = await mongoose.startSession();
    try {
        session.startTransaction();

        const [createdEvent] = await Event.create(
            [
                {
                    title: title.trim(),
                    venue: venue.trim(),
                    eventDate: parsedDate,
                    totalSeats,
                    availableSeats: totalSeats,
                    status: normalizedStatus,
                },
            ],
            { session }
        );

        const seatDocs = seatSpecs.map((spec) => ({
            eventId: createdEvent._id,
            seatNumber: spec.seatNumber,
            tier: spec.tier,
            price: spec.price,
            status: "AVAILABLE",
        }));

        await Seat.insertMany(seatDocs, { session, ordered: true });

        await session.commitTransaction();

        return res.status(201).json(
            new ApiResponse(
                201,
                {
                    event: createdEvent,
                    seatsCreated: seatDocs.length,
                },
                "Event and seats created successfully"
            )
        );
    } catch (error) {
        if (session.inTransaction()) {
            await session.abortTransaction();
        }
        throw error;
    } finally {
        await session.endSession();
    }
});

const getAllEvents = asyncHandler(async (req, res) => {
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 10));
    const skip = (page - 1) * limit;

    const rawStatus =
        typeof req.query.status === "string" && req.query.status.trim() !== ""
            ? req.query.status.trim().toUpperCase()
            : "ACTIVE";

    const filter = {};
    if (rawStatus !== "ALL") {
        if (!ALLOWED_EVENT_STATUSES.has(rawStatus)) {
            throw new ApiError(400, "Invalid event status filter");
        }
        filter.status = rawStatus;
    }

    const [events, total] = await Promise.all([
        Event.find(filter).sort({ eventDate: 1 }).skip(skip).limit(limit).lean(),
        Event.countDocuments(filter),
    ]);

    return res.status(200).json(
        new ApiResponse(
            200,
            {
                events,
                pagination: {
                    page,
                    limit,
                    total,
                    totalPages: Math.ceil(total / limit),
                },
            },
            "Events fetched successfully"
        )
    );
});

const getEventById = asyncHandler(async (req, res) => {
    const { eventId } = req.params;
    if (!mongoose.isValidObjectId(eventId)) {
        throw new ApiError(400, "Valid eventId is required");
    }

    const [event, seats] = await Promise.all([
        Event.findById(eventId).lean(),
        Seat.find({ eventId }).sort({ seatNumber: 1 }).lean(),
    ]);

    if (!event) {
        throw new ApiError(404, "Event not found");
    }

    return res.status(200).json(
        new ApiResponse(
            200,
            {
                event,
                seats,
            },
            "Event details fetched successfully"
        )
    );
});

const updateEventStatus = asyncHandler(async (req, res) => {
    if (req.user?.role !== "ADMIN") {
        throw new ApiError(403, "Only admins can update event status");
    }

    const { eventId } = req.params;
    if (!mongoose.isValidObjectId(eventId)) {
        throw new ApiError(400, "Valid eventId is required");
    }

    const { status } = req.body || {};
    const normalizedStatus = typeof status === "string" ? status.trim().toUpperCase() : "";

    if (!ALLOWED_EVENT_STATUSES.has(normalizedStatus)) {
        throw new ApiError(400, "Valid status is required (DRAFT, ACTIVE, COMPLETED)");
    }

    const updatedEvent = await Event.findByIdAndUpdate(
        eventId,
        { $set: { status: normalizedStatus } },
        { new: true, runValidators: true }
    );

    if (!updatedEvent) {
        throw new ApiError(404, "Event not found");
    }

    return res
        .status(200)
        .json(new ApiResponse(200, updatedEvent, "Event status updated successfully"));
});

export { createEvent, getAllEvents, getEventById, updateEventStatus };

