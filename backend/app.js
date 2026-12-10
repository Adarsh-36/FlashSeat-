import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import helmet from "helmet";

const app = express();

app.use(helmet());
app.use(cors({
    origin: process.env.CORS_ORIGIN === "*" ? true : (process.env.CORS_ORIGIN || "http://localhost:5173"),
    credentials: true
}));

app.use(express.json({ limit: "16kb" }));
app.use(express.urlencoded({ extended: true, limit: "16kb" }));
app.use(express.static("public"));
app.use(cookieParser());

// Mount routes here (must be registered before the error-handling middleware)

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
        message: err.message || "Internal Server Error",
        errors: err.errors || []
    });
});

export { app };
