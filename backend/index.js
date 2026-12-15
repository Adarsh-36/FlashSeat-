import "dotenv/config";
import mongoose from "mongoose";
import connectDB from "./src/config/db.js";
import { connectRedis, closeRedis } from "./src/config/redis.js";
import { closeCheckoutQueue } from "./src/queues/checkout.queue.js";
import { startCheckoutWorker, stopCheckoutWorker } from "./src/workers/checkout.worker.js";
import { startReaperWorker, stopReaperWorker } from "./src/workers/reaper.worker.js";
import { app } from "./app.js";

const port = process.env.PORT || 8000;

let server = null;
let isShuttingDown = false;

const gracefulShutdown = async (signal) => {
    if (isShuttingDown) {
        return;
    }
    isShuttingDown = true;
    console.log(`\nReceived ${signal}. Shutting down gracefully...`);

    try {
        if (server) {
            await new Promise((resolve) => server.close(resolve));
        }

        await Promise.allSettled([
            stopReaperWorker(),
            stopCheckoutWorker(),
            closeCheckoutQueue(),
            closeRedis(),
            mongoose.connection.readyState !== 0 ? mongoose.disconnect() : Promise.resolve(),
        ]);

        process.exit(0);
    } catch (error) {
        console.error("Error during graceful shutdown:", error);
        process.exit(1);
    }
};

process.on("SIGINT", () => gracefulShutdown("SIGINT"));
process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));

const startServer = async () => {
    try {
        await connectDB();
        await connectRedis();

        startCheckoutWorker();
        startReaperWorker();

        server = app.listen(port, () => {
            console.log(`Server is running at port : ${port}`);
        });

        server.on("error", (error) => {
            console.error("Server error:", error);
            throw error;
        });
    } catch (error) {
        console.error("Startup failed:", error);
        process.exit(1);
    }
};

startServer();