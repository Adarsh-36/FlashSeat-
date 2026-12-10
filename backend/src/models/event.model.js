import mongoose, { Schema } from "mongoose";

const eventSchema = new Schema(
    {
        title: {
            type: String,
            required: true,
            trim: true
        },
        venue: {
            type: String,
            required: true,
            trim: true
        },
        eventDate: {
            type: Date,
            required: true
        },
        totalSeats: {
            type: Number,
            required: true,
            min: 0
        },
        availableSeats: {
            type: Number,
            required: true,
            min: 0
        },
        status: {
            type: String,
            enum: ["DRAFT", "ACTIVE", "COMPLETED"],
            default: "DRAFT",
            required: true
        }
    },
    {
        timestamps: true,
        optimisticConcurrency: true
    }
);
    
eventSchema.index({ status: 1, eventDate: 1 });

export const Event = mongoose.model("Event", eventSchema);