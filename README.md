# FlashSeat — High-Concurrency Event Ticketing & Flash-Sale Engine

[![Live Demo](https://img.shields.io/badge/LIVE%20DEMO-FLASH--SEAT--FRONTEND.VERCEL.APP-E11D48?style=for-the-badge&logo=vercel&logoColor=white)](https://flash-seat-frontend.vercel.app)
[![API Status](https://img.shields.io/badge/API%20STATUS-RENDER%20LIVE-10B981?style=for-the-badge&logo=render&logoColor=white)](https://flashseat-5mwg.onrender.com/api/v1/healthcheck)
[![Stack](https://img.shields.io/badge/STACK-MERN%20%2B%20REDIS%20%2B%20BULLMQ-0284C7?style=for-the-badge&logo=redis&logoColor=white)](#tech-stack)

**FlashSeat** is a full-stack event ticketing and flash-sale engine built to handle intense concurrent traffic without overselling or double-booking seats. It combines **atomic Redis Lua locks**, **MongoDB ACID multi-document transactions**, **idempotent checkout APIs**, **asynchronous BullMQ workers**, and a **distributed reaper daemon** to keep inventory strictly consistent under load.

---

## Key Engineering Features

- **Zero Double-Booking (Two-Layer Locking):**
  - **Fast Path (Redis Lua Scripts):** All-or-nothing atomic acquisition (`ACQUIRE_SEAT_LOCKS`), verification (`VERIFY_SEAT_LOCKS`), TTL extension (`EXTEND_SEAT_LOCKS`), and ownership-safe release (`RELEASE_SEAT_LOCKS`) prevent partial holds and deadlocks when users collide on overlapping seats.
  - **Source of Truth (MongoDB ACID Transactions + OCC):** Multi-document transactions atomically transition seats (`AVAILABLE → LOCKED → SOLD`), update `Event.availableSeats`, and create/update `Order` records using Mongoose `optimisticConcurrency` (`__v`).
- **Idempotent Requests (`Idempotency-Key`):**
  - Scoped to `userId` and endpoint in Redis with a SHA-256 request payload fingerprint.
  - Duplicate concurrent requests receive `409 Conflict` (`IDEMPOTENCY_CONFLICT`); payload mismatches return `422 Unprocessable Entity`; completed replays return the cached `2xx` response with `X-Idempotent-Replay: true`.
- **Asynchronous Checkout Pipeline (BullMQ):**
  - `POST /api/v1/orders/:orderId/checkout` extends Redis seat lock TTLs, moves the order to `PROCESSING`, enqueues a deterministic job (`checkout-<orderId>`), and immediately responds with **`202 Accepted`**.
  - A background worker verifies Redis lock ownership, simulates payment authorization, commits the MongoDB confirmation transaction, and releases locks—with `3` retry attempts and exponential backoff for transient errors.
- **Distributed Reaper Daemon:**
  - Uses a short-TTL Redis leader lock (`SET reaper:lock <instanceId> NX PX <ttl>`) so only one backend replica runs each expiration sweep.
  - Periodically transitions expired `PENDING` orders to `EXPIRED`, restores `LOCKED` seats to `AVAILABLE`, increments `Event.availableSeats`, and cleans up orphaned Redis keys.
- **Verification & Load Testing Tooling:**
  - Includes a **`k6` load test script** (`src/scripts/load-test.k6.js`) simulating hot-seat contention across 150 concurrent virtual users.
  - Includes an **inventory & concurrency audit script** (`src/scripts/audit.js`) that asserts zero double-bookings, seat-count conservation, Redis/Mongo lock sync, and BullMQ queue health.

---

## Database Schema & Memory Cache Architecture

![FlashSeat Database Schema](./docs/database-schema.png)

![FlashSeat System Architecture](./docs/architecture.png)

### MongoDB Collections
| Collection | Key Fields | Indexes & Notes |
| :--- | :--- | :--- |
| **`users`** | `username`, `email`, `fullName`, `role` (`USER` \| `ADMIN`), `password` (bcrypt), `refreshToken` | Unique indexes on `username` and `email` |
| **`events`** | `title`, `venue`, `eventDate`, `totalSeats`, `availableSeats`, `status` (`DRAFT` \| `ACTIVE` \| `COMPLETED`) | Compound index `{ status: 1, eventDate: 1 }`; `optimisticConcurrency: true` |
| **`seats`** | `eventId`, `seatNumber`, `tier` (`VIP` \| `GENERAL` \| `BALCONY`), `price`, `status` (`AVAILABLE` \| `LOCKED` \| `SOLD`), `lockedBy`, `lockExpiresAt` | Compound unique index `{ eventId: 1, seatNumber: 1 }`; index `{ status: 1, lockExpiresAt: 1 }` for reaper sweeps |
| **`orders`** | `userId`, `eventId`, `seatIds[]`, `totalAmount`, `status` (`PENDING` \| `PROCESSING` \| `CONFIRMED` \| `FAILED` \| `EXPIRED`), `idempotencyKey`, `failureReason` | Unique index on `idempotencyKey`; compound index `{ userId: 1, createdAt: -1 }` |

### Redis Keys & BullMQ
| Key Pattern | Purpose | TTL / Behavior |
| :--- | :--- | :--- |
| `seat:lock:<eventId>:<seatId>` | Distributed seat ownership lock (value: `userId`) | `300s` on reserve, extended to `600s` on checkout |
| `idem:<userId>:<endpoint>:<key>` | Idempotency state (`IN_PROGRESS` / `COMPLETED` + cached response) | `60s` in-progress lock, `86400s` (24h) cached response |
| `reaper:lock` | Distributed leader mutex for expiration sweeps | `30s` (`NX PX`), released on cycle completion |
| `bull:checkout-queue:*` | BullMQ job queue for async checkout processing | 3 attempts, exponential backoff (`1000ms`) |

---

## Tech Stack

- **Backend:** Node.js, Express 5, MongoDB (Mongoose), Redis (ioredis + Lua), BullMQ, JWT, bcrypt, Helmet
- **Frontend:** React 19, Vite, Tailwind CSS v4, Axios, React Router v7, Lucide Icons
- **Testing & Ops:** k6 (load testing), MongoDB Atlas, Upstash Redis, Render (API), Vercel (UI)

---

## API Overview (`/api/v1`)

### Health
| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/healthcheck` | Public | Verifies MongoDB & Redis readiness (`200` or `503`) |
| `GET` | `/healthcheck/live` | Public | Lightweight server liveness probe |

### Auth
| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/auth/register` | Public | Register a new user account |
| `POST` | `/auth/login` | Public | Authenticate via email or username (sets `httpOnly` cookies + returns JWTs) |
| `POST` | `/auth/logout` | Protected | Clear refresh token and auth cookies |
| `GET` | `/auth/me` | Protected | Fetch authenticated user profile |

### Events
| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/events` | Public | List events (supports `?status=ACTIVE\|DRAFT\|COMPLETED\|ALL&page=&limit=`) |
| `GET` | `/events/:eventId` | Public | Get event metadata and full seat map |
| `POST` | `/events` | Admin | Create an event and bulk-generate tiered seats in an ACID transaction |
| `PATCH` | `/events/:eventId/status` | Admin | Transition event status (`DRAFT` ↔ `ACTIVE` ↔ `COMPLETED`) |

### Orders
| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/orders/reserve` | Protected | Lock seats in Redis + MongoDB (`201` or `409 Conflict`). Optional `Idempotency-Key` |
| `POST` | `/orders/:orderId/checkout` | Protected | Extend locks + enqueue BullMQ job (`202 Accepted`). **Requires `Idempotency-Key`** |
| `POST` | `/orders/:orderId/release` | Protected | Manually cancel a `PENDING` hold and restore seat availability |
| `GET` | `/orders` | Protected | Paginated booking history for the logged-in user |
| `GET` | `/orders/:orderId` | Protected | Fetch/poll order status (`PENDING → PROCESSING → CONFIRMED / FAILED / EXPIRED`) |

---

## Project Structure

```text
FlashSeat/
├── backend/
│   ├── app.js                         # Express app, Helmet, CORS, routes, error handler
│   ├── index.js                       # Server startup, workers init, graceful shutdown
│   ├── constants.js                   # DB_NAME constant
│   └── src/
│       ├── config/                    # MongoDB & Redis connections
│       ├── controllers/               # Auth, Event, Order, Healthcheck handlers
│       ├── middlewares/               # verifyJWT, authorizeRoles, idempotencyGuard
│       ├── models/                    # User, Event, Seat, Order Mongoose schemas
│       ├── queues/                    # BullMQ checkout queue configuration
│       ├── routes/                    # Express route definitions
│       ├── scripts/                   # seed.js, audit.js, load-test.k6.js
│       ├── services/                  # lock.services.js & reservation.services.js
│       ├── utils/                     # ApiError, ApiResponse, asyncHandler, luaScripts
│       └── workers/                   # checkout.worker.js & reaper.worker.js
└── frontend/
    ├── src/
    │   ├── api/                       # Axios client & endpoint wrappers
    │   ├── components/                # Navbar (live DB/Redis pill), ProtectedRoute, StatusBadge
    │   ├── context/                   # AuthContext
    │   ├── pages/                     # Events, EventDetail, OrderCheckout, Orders, Admin, Auth
    │   └── utils/                     # Formatters & lock expiry helpers
    └── vite.config.js
```

---

## Local Setup

### Prerequisites
- Node.js (v18+)
- MongoDB Atlas (or local Replica Set — required for multi-document ACID transactions)
- Redis (Upstash or local Redis server)

### 1. Backend Setup
```bash
cd backend
npm install
```

Create `backend/.env`:
```env
PORT=8000
NODE_ENV=development
MONGO_DB_URI=mongodb+srv://<user>:<password>@<cluster>.mongodb.net
REDIS_URL=redis://127.0.0.1:6379
CORS_ORIGIN=http://localhost:5173

ACCESS_TOKEN_SECRET=your_access_secret
ACCESS_TOKEN_EXPIRY=1d
REFRESH_TOKEN_SECRET=your_refresh_secret
REFRESH_TOKEN_EXPIRY=10d

# Optional tuning (defaults shown)
SEAT_LOCK_TTL_SECONDS=300
CHECKOUT_LOCK_TTL_SECONDS=600
CHECKOUT_WORKER_CONCURRENCY=10
PAYMENT_SIM_LATENCY_MS=50
REAPER_INTERVAL_MS=15000
```

Seed the database (creates an admin account, 50 load-test users, and 2 active events) and start the server:
```bash
npm run seed
npm run dev
```

### 2. Frontend Setup
```bash
cd frontend
npm install
```

Create `frontend/.env`:
```env
VITE_API_BASE_URL=http://localhost:8000/api/v1
```

Start the dev server:
```bash
npm run dev
```

### Default Seeded Credentials
- **Admin:** `admin@flashseat.dev` (username: `admin`) / `Admin@1234`
- **Load-Test Users:** `loaduser1` through `loaduser50` / `LoadUser@1234`

---

## Load Testing & Integrity Audit

### Run the k6 Contention Test
With the backend running and database seeded:
```bash
k6 run backend/src/scripts/load-test.k6.js
```

### Run the Inventory & Lock Audit
```bash
cd backend
npm run audit
```
The audit script verifies:
1. **Zero double-bookings** across `PENDING`, `PROCESSING`, and `CONFIRMED` orders.
2. **Seat count conservation** (`AVAILABLE + LOCKED + SOLD === event.totalSeats` and `AVAILABLE === event.availableSeats`).
3. **Redis ↔ MongoDB lock parity** (no expired holds or dangling Redis lock keys).
4. **Order & BullMQ queue health** (no stuck `PROCESSING` orders).

