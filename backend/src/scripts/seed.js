/*
CORE FUNCTIONALITIES NEEDED -
Environment & Connections: Loads dotenv/config, connects to MongoDB (connectDB) and Redis (connectRedis), and clears stale seat:lock:* and idem:* keys in Redis so old TTL locks don't pollute fresh runs.

Idempotent Reset / Upsert: Clears existing User, Event, Seat, and Order collections (or upserts by unique email/username and event title) so npm run seed can be re-run cleanly anytime.

Test Accounts Creation:

1 ADMIN user (e.g., admin@flashseat.dev / admin) so you can hit createEvent and updateEventStatus.

A pool of USER accounts (e.g., loaduser1 through loaduser50 with a shared known password) so load-test.k6.js virtual users can log in concurrently without hitting registration bottlenecks.

Flash-Sale Event & Seat Map Generation: Creates 1–2 ACTIVE events (using a MongoDB ACID transaction mirroring createEvent in event.controller.js) with predictable seat counts across "VIP", "GENERAL", and "BALCONY" tiers (e.g., 100–500 seats) so k6 has realistic contention.

Graceful Exit: Closes Mongoose and Redis (closeRedis()) and prints the seeded eventId and test credentials to stdout.

KEY FUNCTIONS & EXPORTS -
clearStaleRedisKeys()

seedUsers()

seedEventsAndSeats()

runSeed() (main entrypoint with try/finally cleanup)
*/
import "dotenv/config";
import { pathToFileURL } from "node:url";
import mongoose from "mongoose";
import bcrypt from "bcrypt";
import connectDB from "../config/db.js";
import { redis, connectRedis, closeRedis } from "../config/redis.js";
import { User } from "../models/user.model.js";
import { Event } from "../models/event.model.js";
import { Seat } from "../models/seat.model.js";
import { Order } from "../models/order.model.js";

const DEFAULT_ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD || "Admin@1234";
const DEFAULT_LOAD_USER_PASSWORD = process.env.SEED_USER_PASSWORD || "LoadUser@1234";
const DEFAULT_LOAD_USER_COUNT = Number(process.env.SEED_USER_COUNT) || 50;

const deleteKeysByPattern = async (pattern) => {
    let deletedCount = 0;
    const stream = redis.scanStream({ match: pattern, count: 200 });

    for await (const keys of stream) {
        if (keys.length > 0) {
            deletedCount += await redis.unlink(...keys);
        }
    }

    return deletedCount;
};

const clearStaleRedisKeys = async () => {
    const [seatLocksDeleted, idemKeysDeleted] = await Promise.all([
        deleteKeysByPattern("seat:lock:*"),
        deleteKeysByPattern("idem:*"),
    ]);

    return {
        seatLocksDeleted,
        idemKeysDeleted,
        totalDeleted: seatLocksDeleted + idemKeysDeleted,
    };
};

const seedUsers = async ({
    userCount = DEFAULT_LOAD_USER_COUNT,
    adminPassword = DEFAULT_ADMIN_PASSWORD,
    loadUserPassword = DEFAULT_LOAD_USER_PASSWORD,
} = {}) => {
    const [hashedAdminPassword, hashedLoadUserPassword] = await Promise.all([
        bcrypt.hash(adminPassword, 10),
        bcrypt.hash(loadUserPassword, 10),
    ]);

    const userDocs = [
        {
            username: "admin",
            email: "admin@flashseat.dev",
            fullName: "FlashSeat Admin",
            role: "ADMIN",
            password: hashedAdminPassword,
        },
    ];

    for (let i = 1; i <= userCount; i++) {
        userDocs.push({
            username: `loaduser${i}`,
            email: `loaduser${i}@flashseat.dev`,
            fullName: `Load User ${i}`,
            role: "USER",
            password: hashedLoadUserPassword,
        });
    }

    const insertedUsers = await User.insertMany(userDocs, { ordered: true });

    return {
        totalUsers: insertedUsers.length,
        admin: {
            id: insertedUsers[0]._id,
            username: "admin",
            email: "admin@flashseat.dev",
            password: adminPassword,
        },
        loadUsers: {
            count: userCount,
            usernameRange: `loaduser1..loaduser${userCount}`,
            password: loadUserPassword,
        },
    };
};

const buildSeatsForEvent = (eventId, sections) => {
    const seats = [];

    for (const { prefix, count, tier, price } of sections) {
        for (let i = 1; i <= count; i++) {
            seats.push({
                eventId,
                seatNumber: `${prefix}${i}`,
                tier,
                price,
                status: "AVAILABLE",
            });
        }
    }

    return seats;
};

const seedEventsAndSeats = async () => {
    const eventSpecs = [
        {
            title: "FlashSeat Neon World Tour",
            venue: "Mumbai Dome Arena",
            eventDate: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000),
            sections: [
                { prefix: "VIP-", count: 40, tier: "VIP", price: 2500 },
                { prefix: "GEN-", count: 100, tier: "GENERAL", price: 1000 },
                { prefix: "BAL-", count: 60, tier: "BALCONY", price: 600 },
            ],
        },
        {
            title: "Midnight Synth Festival",
            venue: "Bengaluru Tech Grounds",
            eventDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
            sections: [
                { prefix: "VIP-", count: 20, tier: "VIP", price: 2000 },
                { prefix: "GEN-", count: 50, tier: "GENERAL", price: 800 },
                { prefix: "BAL-", count: 30, tier: "BALCONY", price: 500 },
            ],
        },
    ];

    const session = await mongoose.startSession();
    try {
        session.startTransaction();
        const seededEvents = [];

        for (const spec of eventSpecs) {
            const totalSeats = spec.sections.reduce((sum, s) => sum + s.count, 0);

            const [createdEvent] = await Event.create(
                [
                    {
                        title: spec.title,
                        venue: spec.venue,
                        eventDate: spec.eventDate,
                        totalSeats,
                        availableSeats: totalSeats,
                        status: "ACTIVE",
                    },
                ],
                { session }
            );

            const seatDocs = buildSeatsForEvent(createdEvent._id, spec.sections);
            await Seat.insertMany(seatDocs, { session, ordered: true });

            seededEvents.push({
                eventId: createdEvent._id.toString(),
                title: createdEvent.title,
                totalSeats,
            });
        }

        await session.commitTransaction();
        return seededEvents;
    } catch (error) {
        if (session.inTransaction()) {
            await session.abortTransaction();
        }
        throw error;
    } finally {
        await session.endSession();
    }
};

const runSeed = async () => {
    try {
        await connectDB();
        await connectRedis();

        const redisCleanup = await clearStaleRedisKeys();

        await Promise.all([
            Order.deleteMany({}),
            Seat.deleteMany({}),
            Event.deleteMany({}),
            User.deleteMany({}),
        ]);

        const usersSummary = await seedUsers();
        const eventsSummary = await seedEventsAndSeats();

        console.log("\n=== FlashSeat Seed Complete ===");
        console.log("Redis keys cleared:", redisCleanup);
        console.log("Admin credentials:", {
            username: usersSummary.admin.username,
            email: usersSummary.admin.email,
            password: usersSummary.admin.password,
        });
        console.log("Load-test users:", usersSummary.loadUsers);
        console.log("Seeded events:", eventsSummary);

        return { redisCleanup, usersSummary, eventsSummary };
    } finally {
        await Promise.allSettled([
            mongoose.connection.readyState !== 0 ? mongoose.disconnect() : Promise.resolve(),
            closeRedis(),
        ]);
    }
};

const isDirectExecution =
    process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectExecution) {
    runSeed().catch((error) => {
        console.error("Seed failed:", error);
        process.exitCode = 1;
    });
}

export { clearStaleRedisKeys, seedUsers, seedEventsAndSeats, runSeed };
