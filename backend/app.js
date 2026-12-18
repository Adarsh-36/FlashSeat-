import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import helmet from "helmet";
import healthcheckRouter from "./src/routes/healthcheck.routes.js";
import authRouter from "./src/routes/auth.routes.js";
import eventRouter from "./src/routes/event.routes.js";
import orderRouter from "./src/routes/order.routes.js";
import { ApiError } from "./src/utils/ApiError.js";

const app = express();

app.use(helmet());
app.use(cors({
    origin: process.env.CORS_ORIGIN === "*" ? true : (process.env.CORS_ORIGIN || "http://localhost:5173"),
    credentials: true,
    exposedHeaders: ["X-Idempotent-Replay"]
}));

app.use(express.json({ limit: "16kb" }));
app.use(express.urlencoded({ extended: true, limit: "16kb" }));
app.use(express.static("public"));
app.use(cookieParser());

app.use("/api/v1/healthcheck", healthcheckRouter);
app.use("/api/v1/auth", authRouter);
app.use("/api/v1/events", eventRouter);
app.use("/api/v1/orders", orderRouter);

app.use((req, res, next) => {
    next(new ApiError(404, `Route not found: ${req.method} ${req.originalUrl}`));
});

app.use((err, req, res, next) => {
    if (res.headersSent) {
        return next(err);
    }

    const rawStatus = err.statusCode ?? err.status ?? err.code;
    const statusCode =
        typeof rawStatus === "number" && rawStatus >= 100 && rawStatus < 600
            ? rawStatus
            : 500;

    return res.status(statusCode).json({
        success: false,
        statusCode,
        message: err.message || "Internal Server Error",
        code: err.code || null,
        errors: err.errors || []
    });
});

export { app };
