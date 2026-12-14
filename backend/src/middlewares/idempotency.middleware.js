/*
idempotencyGuard(options = {}) (or a direct middleware function verifyIdempotency(req, res, next) wrapped with asyncHandler):
Key Extraction & Validation: Reads req.headers["idempotency-key"]. Can either enforce its presence (ApiError(400, "Idempotency-Key header is required")) when configured as required (e.g., on initiateCheckout) or pass through (next()) if optional.   Namespacing & Payload Fingerprinting: Scopes the Redis key to the authenticated user and route (e.g., idem:${req.user._id}:${req.baseUrl}${req.path}:${idempotencyKey}) and optionally hashes req.body + req.params (via node:crypto) so reusing the same Idempotency-Key with different parameters returns ApiError(422, "Idempotency key reused with different request payload").Atomic Lock / State Check (SET key value NX EX <ttl>):IN_PROGRESS state: If the key already exists in Redis with status "IN_PROGRESS" (a concurrent duplicate request arrived before the first finished), reject immediately with ApiError(409, "A request with this Idempotency-Key is currently in progress") (with code "IDEMPOTENCY_CONFLICT").COMPLETED state: If the key exists with a cached response ({ statusCode, body }), short-circuit the controller and immediately return res.status(cached.statusCode).json(cached.body) (optionally setting an X-Idempotent-Replay: true header).Response Interception & Cache Persistence: Wraps res.json (or listens to res.on("finish")) so that:On 2xx responses (such as 201 Created from reserveSeats or 202 Accepted from initiateCheckout), it overwrites the Redis key with { status: "COMPLETED", statusCode, body } and a 24-hour TTL (86400s).   On 4xx/5xx errors or aborted connections, it deletes the "IN_PROGRESS" Redis key so the client can safely retry with the same key.

Internal Helper Functions (within idempotency.middleware.js):

buildRedisIdempotencyKey(req, rawKey): Formats the deterministic Redis key scoped by userId and endpoint.

computeRequestHash(req): Creates a SHA-256 digest of req.params and req.body to detect payload mismatches on key reuse.

attachResponseCacheHook(req, res, redisKey, requestHash, ttlSeconds): Intercepts res.json to persist successful responses to Redis and cleans up the lock key on failure.
*/
import crypto from "node:crypto";
import { redis } from "../config/redis.js";
import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/ApiError.js";

const DEFAULT_CACHE_TTL_SECONDS = 86400; // 24 hours
const DEFAULT_LOCK_TTL_SECONDS = 60;

const buildRedisIdempotencyKey = (req, rawKey) => {
    const scope = req.user?._id ? req.user._id.toString() : "anon";
    const endpoint = `${req.baseUrl || ""}${req.path || ""}`;
    return `idem:${scope}:${endpoint}:${rawKey}`;
};

const computeRequestHash = (req) => {
    const payload = {
        params: req.params || {},
        body: req.body || {},
    };
    return crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
};

const attachResponseCacheHook = (req, res, redisKey, requestHash, ttlSeconds) => {
    let settled = false;
    const originalJson = res.json.bind(res);

    res.json = (body) => {
        settled = true;
        const statusCode = res.statusCode || 200;

        if (statusCode >= 200 && statusCode < 300) {
            const record = JSON.stringify({
                status: "COMPLETED",
                requestHash,
                statusCode,
                body,
            });
            redis.set(redisKey, record, "EX", ttlSeconds).catch((err) => {
                console.error("Idempotency cache persist error:", err.message);
            });
        } else {
            redis.del(redisKey).catch((err) => {
                console.error("Idempotency key cleanup error:", err.message);
            });
        }

        return originalJson(body);
    };

    res.on("close", () => {
        if (!settled && !res.writableEnded) {
            redis.del(redisKey).catch((err) => {
                console.error("Idempotency aborted-request cleanup error:", err.message);
            });
        }
    });
};

const idempotencyGuard = ({
    required = true,
    ttlSeconds = DEFAULT_CACHE_TTL_SECONDS,
    lockTtlSeconds = DEFAULT_LOCK_TTL_SECONDS,
} = {}) =>
    asyncHandler(async (req, res, next) => {
        const headerValue = req.headers["idempotency-key"];
        const rawKey = typeof headerValue === "string" ? headerValue.trim() : "";

        if (!rawKey) {
            if (required) {
                throw new ApiError(400, "Idempotency-Key header is required");
            }
            return next();
        }

        const redisKey = buildRedisIdempotencyKey(req, rawKey);
        const requestHash = computeRequestHash(req);
        const inProgressValue = JSON.stringify({
            status: "IN_PROGRESS",
            requestHash,
        });

        const acquired = await redis.set(
            redisKey,
            inProgressValue,
            "EX",
            lockTtlSeconds,
            "NX"
        );

        if (acquired !== "OK") {
            const existingRaw = await redis.get(redisKey);
            if (!existingRaw) {
                throw new ApiError(
                    409,
                    "A request with this Idempotency-Key is currently in progress",
                    [],
                    "",
                    "IDEMPOTENCY_CONFLICT"
                );
            }

            const existing = JSON.parse(existingRaw);

            if (existing.requestHash && existing.requestHash !== requestHash) {
                throw new ApiError(
                    422,
                    "Idempotency key reused with different request payload",
                    [],
                    "",
                    "IDEMPOTENCY_PAYLOAD_MISMATCH"
                );
            }

            if (existing.status === "IN_PROGRESS") {
                throw new ApiError(
                    409,
                    "A request with this Idempotency-Key is currently in progress",
                    [],
                    "",
                    "IDEMPOTENCY_CONFLICT"
                );
            }

            if (existing.status === "COMPLETED") {
                res.setHeader("X-Idempotent-Replay", "true");
                return res.status(existing.statusCode).json(existing.body);
            }
        }

        attachResponseCacheHook(req, res, redisKey, requestHash, ttlSeconds);
        return next();
    });

const verifyIdempotency = idempotencyGuard();

export {
    idempotencyGuard,
    verifyIdempotency,
    buildRedisIdempotencyKey,
    computeRequestHash,
    attachResponseCacheHook,
};
