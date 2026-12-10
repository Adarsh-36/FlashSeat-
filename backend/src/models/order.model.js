import mongoose, { Schema } from "mongoose";

const orderSchema = new Schema(
    {
        userId: {
            type: Schema.Types.ObjectId,
            ref: "User",
            required: true
        },
        eventId: {
            type: Schema.Types.ObjectId,
            ref: "Event",
            required: true
        },
        seatIds: {
            type: [
                {
                    type: Schema.Types.ObjectId,
                    ref: "Seat"
                }
            ],
            required: true,
            validate: {
                validator: (arr) => Array.isArray(arr) && arr.length > 0,
                message: "At least one seatId is required"
            }
        },
        totalAmount: {
            type: Number,
            required: true,
            min: 0
        },
        status: {
            type: String,
            enum: ["PENDING", "PROCESSING", "CONFIRMED", "FAILED", "EXPIRED"],
            default: "PENDING",
            required: true
        },
        idempotencyKey: {
            type: String,
            required: true,
            trim: true
        },
        failureReason: {
            type: String,
            default: null
        }
    },
    {
        timestamps: true,
        optimisticConcurrency: true
    }
);

orderSchema.index({ idempotencyKey: 1 }, { unique: true });
orderSchema.index({ userId: 1, createdAt: -1 });

export const Order = mongoose.model("Order", orderSchema);
