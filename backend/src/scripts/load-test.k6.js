/*
CORE FUNCTIONALITIES - 
Load Stages & Thresholds (export const options):

Configures ramping VUs (e.g., ramp up to 100–200 concurrent VUs spiking on the same event/seats) and strict SLO thresholds (http_req_duration: ['p(95)<500'], custom error-rate checks excluding expected 409 Conflict lock rejections).

setup() Lifecycle Hook:

Fetches the active event (GET /api/v1/events) and its full seat map (GET /api/v1/events/:eventId) to extract eventId and the array of AVAILABLE seatIds.

Logs in the seeded USER pool via POST /api/v1/auth/login (capturing data.accessToken from the JSON response, which loginUser specifically returns alongside cookies for k6) and passes { eventId, seatIds, tokens } to VUs.

Default VU Scenario (export default function (data)):

Hot-Seat Contention: Intentionally picks from a small subset of popular seats (or random seats) so dozens of VUs collide on the exact same seatId at the exact same millisecond.

Step 1 — Reserve (POST /api/v1/orders/reserve): Sends Authorization: Bearer <token> and a unique Idempotency-Key (uuidv4()). Asserts status is either 201 (lock won) or 409 (SEAT_ALREADY_LOCKED)—flagging any 500 or unexpected 400 as a failure.

Step 2 — Idempotency Replay Probe (Optional subset of VUs): Re-sends the exact same POST /api/v1/orders/:orderId/checkout request twice with the same Idempotency-Key to verify 202 Accepted + X-Idempotent-Replay: true without creating duplicate BullMQ jobs.

Step 3 — Checkout & Poll (POST /api/v1/orders/:orderId/checkout -> GET /api/v1/orders/:orderId): Enqueues the BullMQ job (202 Accepted) and polls getOrderById until the order reaches CONFIRMED or FAILED.

Custom k6 Metrics: Tracks Counter metrics for seats_reserved, lock_conflicts_409, orders_confirmed, and unexpected_errors, plus handleSummary(data) to write k6-results.json.

KEY FUNCTIONS - 
setup()

reserveSeatsRequest(token, eventId, seatIds, idempotencyKey)

checkoutOrderRequest(token, orderId, idempotencyKey)

pollOrderUntilSettled(token, orderId)

export default function (data)

handleSummary(data)
*/
import http from "k6/http";
import crypto from "k6/crypto";
import { check, sleep } from "k6";
import { Counter, Rate, Trend } from "k6/metrics";

const BASE_URL = __ENV.BASE_URL || "http://localhost:8000/api/v1";
const USER_PASSWORD = __ENV.SEED_USER_PASSWORD || "LoadUser@1234";
const USER_POOL_SIZE = Number(__ENV.SEED_USER_COUNT || 50);
const HOT_SEAT_POOL_SIZE = Number(__ENV.HOT_SEAT_POOL_SIZE || 15);
const POLL_MAX_ATTEMPTS = Number(__ENV.POLL_MAX_ATTEMPTS || 20);
const POLL_INTERVAL_SECONDS = Number(__ENV.POLL_INTERVAL_SECONDS || 0.25);

// Custom k6 metrics
const seatsReserved = new Counter("seats_reserved");
const lockConflicts409 = new Counter("lock_conflicts_409");
const ordersConfirmed = new Counter("orders_confirmed");
const ordersFailed = new Counter("orders_failed");
const idempotencyReplays = new Counter("idempotency_replays");
const unexpectedErrors = new Counter("unexpected_errors");
const unexpectedErrorRate = new Rate("unexpected_error_rate");
const checkoutSettlementDuration = new Trend("checkout_settlement_duration_ms");

// Treat 2xx and expected 409 Conflict as expected HTTP statuses in k6's built-in http_req_failed
http.setResponseCallback(http.expectedStatuses(200, 201, 202, 409));

export const options = {
    stages: [
        { duration: "10s", target: 30 },  // Warm-up ramp
        { duration: "20s", target: 120 }, // Flash-sale spike
        { duration: "20s", target: 150 }, // Peak contention
        { duration: "10s", target: 0 },   // Cool-down
    ],
    thresholds: {
        http_req_duration: ["p(95)<500", "p(99)<1000"],
        unexpected_error_rate: ["rate<0.01"],
        unexpected_errors: ["count<5"],
    },
};

const generateUuidV4 = () => {
    const bytes = new Uint8Array(crypto.randomBytes(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;

    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

const buildAuthHeaders = (token, idempotencyKey = null) => {
    const headers = {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
    };
    if (idempotencyKey) {
        headers["Idempotency-Key"] = idempotencyKey;
    }
    return headers;
};

export function setup() {
    // 1. Fetch active events
    const eventsRes = http.get(`${BASE_URL}/events?status=ACTIVE&limit=10`, {
        tags: { name: "GET /events" },
    });

    if (eventsRes.status !== 200) {
        throw new Error(`setup() failed to fetch events: ${eventsRes.status} ${eventsRes.body}`);
    }

    const events = eventsRes.json("data.events") || [];
    if (events.length === 0) {
        throw new Error("setup() found no ACTIVE events. Run seed script first.");
    }

    const eventId = events[0]._id;

    // 2. Fetch full seat map for the selected event
    const eventDetailRes = http.get(`${BASE_URL}/events/${eventId}`, {
        tags: { name: "GET /events/:eventId" },
    });

    if (eventDetailRes.status !== 200) {
        throw new Error(
            `setup() failed to fetch event details: ${eventDetailRes.status} ${eventDetailRes.body}`
        );
    }

    const seats = eventDetailRes.json("data.seats") || [];
    const availableSeatIds = seats
        .filter((seat) => seat.status === "AVAILABLE")
        .map((seat) => seat._id);

    if (availableSeatIds.length === 0) {
        throw new Error(`setup() found no AVAILABLE seats for event ${eventId}`);
    }

    // 3. Log in seeded USER pool
    const tokens = [];
    for (let i = 1; i <= USER_POOL_SIZE; i++) {
        const loginRes = http.post(
            `${BASE_URL}/auth/login`,
            JSON.stringify({
                username: `loaduser${i}`,
                password: USER_PASSWORD,
            }),
            {
                headers: { "Content-Type": "application/json" },
                tags: { name: "POST /auth/login" },
            }
        );

        if (loginRes.status === 200) {
            const accessToken = loginRes.json("data.accessToken");
            if (accessToken) {
                tokens.push(accessToken);
            }
        }
    }

    if (tokens.length === 0) {
        throw new Error("setup() failed to log in any seeded load users.");
    }

    return {
        eventId,
        seatIds: availableSeatIds,
        tokens,
    };
}

export function reserveSeatsRequest(token, eventId, seatIds, idempotencyKey) {
    return http.post(
        `${BASE_URL}/orders/reserve`,
        JSON.stringify({ eventId, seatIds }),
        {
            headers: buildAuthHeaders(token, idempotencyKey),
            tags: { name: "POST /orders/reserve" },
        }
    );
}

export function checkoutOrderRequest(token, orderId, idempotencyKey) {
    return http.post(
        `${BASE_URL}/orders/${orderId}/checkout`,
        JSON.stringify({}),
        {
            headers: buildAuthHeaders(token, idempotencyKey),
            tags: { name: "POST /orders/:orderId/checkout" },
        }
    );
}

export function pollOrderUntilSettled(token, orderId) {
    const startTime = Date.now();

    for (let attempt = 0; attempt < POLL_MAX_ATTEMPTS; attempt++) {
        const res = http.get(`${BASE_URL}/orders/${orderId}`, {
            headers: buildAuthHeaders(token),
            tags: { name: "GET /orders/:orderId" },
        });

        if (res.status !== 200) {
            unexpectedErrors.add(1);
            unexpectedErrorRate.add(true);
            return { settled: false, status: "HTTP_ERROR", res };
        }

        const status = res.json("data.status");
        if (status === "CONFIRMED" || status === "FAILED" || status === "EXPIRED") {
            checkoutSettlementDuration.add(Date.now() - startTime);
            return { settled: true, status, res };
        }

        sleep(POLL_INTERVAL_SECONDS);
    }

    return { settled: false, status: "TIMEOUT", res: null };
}

export default function (data) {
    const token = data.tokens[(__VU - 1) % data.tokens.length];

    // Hot-seat contention: focus VUs on the first N popular seats so requests collide
    const hotPoolSize = Math.min(HOT_SEAT_POOL_SIZE, data.seatIds.length);
    const chosenSeatId = data.seatIds[Math.floor(Math.random() * hotPoolSize)];

    // Step 1: Reserve seat
    const reserveKey = generateUuidV4();
    const reserveRes = reserveSeatsRequest(token, data.eventId, [chosenSeatId], reserveKey);

    const isExpectedReserveStatus = reserveRes.status === 201 || reserveRes.status === 409;
    check(reserveRes, {
        "reserve status is 201 or 409": () => isExpectedReserveStatus,
    });

    if (!isExpectedReserveStatus) {
        unexpectedErrors.add(1);
        unexpectedErrorRate.add(true);
        return;
    }

    unexpectedErrorRate.add(false);

    if (reserveRes.status === 409) {
        lockConflicts409.add(1);
        return;
    }

    seatsReserved.add(1);
    const orderId = reserveRes.json("data.order._id");
    if (!orderId) {
        unexpectedErrors.add(1);
        unexpectedErrorRate.add(true);
        return;
    }

    // Step 2: Initiate checkout (with optional idempotency replay probe on 20% of winning VUs)
    const checkoutKey = generateUuidV4();
    const checkoutRes = checkoutOrderRequest(token, orderId, checkoutKey);

    const checkoutOk = check(checkoutRes, {
        "checkout accepted (202)": (r) => r.status === 202,
    });

    if (!checkoutOk) {
        unexpectedErrors.add(1);
        unexpectedErrorRate.add(true);
        return;
    }

    if (__ITER % 5 === 0) {
        const replayRes = checkoutOrderRequest(token, orderId, checkoutKey);
        const replayHeader =
            replayRes.headers["X-Idempotent-Replay"] ||
            replayRes.headers["x-idempotent-replay"];

        const replayOk = check(replayRes, {
            "idempotency replay returns 202": (r) => r.status === 202,
            "idempotency replay header present": () => replayHeader === "true",
        });

        if (replayOk) {
            idempotencyReplays.add(1);
        } else {
            unexpectedErrors.add(1);
            unexpectedErrorRate.add(true);
        }
    }

    // Step 3: Poll order until BullMQ worker settles it (CONFIRMED / FAILED)
    const pollResult = pollOrderUntilSettled(token, orderId);

    if (pollResult.status === "CONFIRMED") {
        ordersConfirmed.add(1);
    } else if (pollResult.status === "FAILED" || pollResult.status === "EXPIRED") {
        ordersFailed.add(1);
    }

    check(pollResult, {
        "order settled by worker": (r) => r.settled === true,
    });
}

export function handleSummary(data) {
    return {
        "k6-results.json": JSON.stringify(data, null, 2),
        stdout: JSON.stringify(
            {
                metrics: {
                    http_req_duration_p95: data.metrics?.http_req_duration?.values?.["p(95)"],
                    http_req_duration_p99: data.metrics?.http_req_duration?.values?.["p(99)"],
                    seats_reserved: data.metrics?.seats_reserved?.values?.count || 0,
                    lock_conflicts_409: data.metrics?.lock_conflicts_409?.values?.count || 0,
                    orders_confirmed: data.metrics?.orders_confirmed?.values?.count || 0,
                    orders_failed: data.metrics?.orders_failed?.values?.count || 0,
                    idempotency_replays: data.metrics?.idempotency_replays?.values?.count || 0,
                    unexpected_errors: data.metrics?.unexpected_errors?.values?.count || 0,
                },
            },
            null,
            2
        ),
    };
}
