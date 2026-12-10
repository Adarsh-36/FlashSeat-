import mongoose, { Schema } from "mongoose";

const seatSchema = new Schema(
    {
        eventId: {
            type: Schema.Types.ObjectId,
            ref: "Event",
            required: true
        },
        seatNumber: {
            type: String,
            required: true,
            trim: true
        },
        tier: {
            type: String,
            enum: ["VIP", "GENERAL", "BALCONY"],
            required: true
        },
        price: {
            type: Number,
            required: true,
            min: 0
        },
        status: {
            type: String,
            enum: ["AVAILABLE", "LOCKED", "SOLD"],
            default: "AVAILABLE",
            required: true
        },
        lockedBy: {
            type: Schema.Types.ObjectId,
            ref: "User",
            default: null
        },
        lockExpiresAt: {
            type: Date,
            default: null
        }
    },
    {
        timestamps: true,
        optimisticConcurrency: true
    }
);

seatSchema.index({ eventId: 1, seatNumber: 1 }, { unique: true });
seatSchema.index({ status: 1, lockExpiresAt: 1 });

export const Seat = mongoose.model("Seat", seatSchema);
