/*healthcheck: Verifies live connectivity for both MongoDB (mongoose.connection.readyState === 1) and Redis (await redis.ping()), returning 200 OK with service status and uptime, or 503 Service Unavailable if either dependency is degraded.*/
import mongoose from "mongoose";
import { redis } from "../config/redis.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { asyncHandler } from "../utils/asyncHandler.js";

const REDIS_PING_TIMEOUT_MS = 2000;

const checkRedisHealth = async () => {
    let timeoutId;
    try {
        const timeoutPromise = new Promise((_, reject) => {
            timeoutId = setTimeout(
                () => reject(new Error("Redis ping timed out")),
                REDIS_PING_TIMEOUT_MS
            );
        });

        const pong = await Promise.race([redis.ping(), timeoutPromise]);
        return pong === "PONG" ? "up" : "down";
    } catch {
        return "down";
    } finally {
        clearTimeout(timeoutId);
    }
};

/**
 * Readiness / dependency healthcheck:
 * Verifies MongoDB and Redis connectivity and returns 200 OK or 503 Service Unavailable.
 */
const healthCheck = asyncHandler(async (req, res) => {
    const mongoStatus = mongoose.connection.readyState === 1 ? "up" : "down";
    const redisStatus = await checkRedisHealth();

    const isHealthy = mongoStatus === "up" && redisStatus === "up";
    const statusCode = isHealthy ? 200 : 503;

    const payload = {
        status: isHealthy ? "ok" : "degraded",
        uptime: Number(process.uptime().toFixed(2)),
        timestamp: new Date().toISOString(),
        services: {
            mongodb: mongoStatus,
            redis: redisStatus,
        },
    };

    return res
        .status(statusCode)
        .json(
            new ApiResponse(
                statusCode,
                payload,
                isHealthy ? "Service is healthy" : "Service unavailable: dependency degraded"
            )
        );
});

/**
 * Lightweight liveness probe:
 * Confirms the Node.js HTTP server is responsive without querying external dependencies.
 */
const livenessCheck = asyncHandler(async (req, res) => {
    return res.status(200).json(
        new ApiResponse(
            200,
            {
                status: "alive",
                uptime: Number(process.uptime().toFixed(2)),
                timestamp: new Date().toISOString(),
            },
            "Server is alive"
        )
    );
});

export { healthCheck, livenessCheck };
