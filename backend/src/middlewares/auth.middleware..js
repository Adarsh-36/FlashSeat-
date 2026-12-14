/*
1. verifyJWT(req, res, next) (wrapped with asyncHandler):
Extracts the token from req.cookies?.accessToken or the Authorization header (Bearer <token>).

Throws ApiError(401, "Unauthorized request") if no token is present.

Verifies the token using jwt.verify(token, process.env.ACCESS_TOKEN_SECRET) (mapping TokenExpiredError / JsonWebTokenError to ApiError(401, ...)).

Queries User.findById(decodedToken._id).select("-password -refreshToken") and throws ApiError(401, "Invalid access token") if the user no longer exists.

Attaches the sanitized user document to req.user and calls next().

2. authorizeRoles(...allowedRoles) (Optional helper):
A higher-order middleware factory (e.g., authorizeRoles("ADMIN")) that checks allowedRoles.includes(req.user?.role) and throws ApiError(403, "Forbidden") if unauthorized. While event.controller.js already checks req.user?.role !== "ADMIN" inline, having this middleware keeps event.routes.js clean and declarative.
*/
import jwt from "jsonwebtoken";
import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/ApiError.js";
import { User } from "../models/user.model.js";

const extractToken = (req) => {
    const cookieToken = req.cookies?.accessToken;
    if (typeof cookieToken === "string" && cookieToken.trim() !== "") {
        return cookieToken.trim();
    }

    const authHeader = req.header("Authorization");
    if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
        const bearerToken = authHeader.slice(7).trim();
        if (bearerToken !== "") {
            return bearerToken;
        }
    }

    return null;
};

const verifyJWT = asyncHandler(async (req, res, next) => {
    const token = extractToken(req);
    if (!token) {
        throw new ApiError(401, "Unauthorized request");
    }

    let decodedToken;
    try {
        decodedToken = jwt.verify(token, process.env.ACCESS_TOKEN_SECRET);
    } catch (error) {
        if (error?.name === "TokenExpiredError") {
            throw new ApiError(401, "Access token expired", [], "", "TOKEN_EXPIRED");
        }
        throw new ApiError(401, "Invalid access token");
    }

    if (!decodedToken?._id) {
        throw new ApiError(401, "Invalid access token");
    }

    const user = await User.findById(decodedToken._id).select("-password -refreshToken");
    if (!user) {
        throw new ApiError(401, "Invalid access token");
    }

    req.user = user;
    next();
});

const authorizeRoles = (...allowedRoles) => {
    const normalizedRoles = allowedRoles.map((role) => String(role).toUpperCase());

    return (req, res, next) => {
        if (!req.user) {
            throw new ApiError(401, "Unauthorized request");
        }

        const userRole = String(req.user.role || "").toUpperCase();
        if (!normalizedRoles.includes(userRole)) {
            throw new ApiError(403, "Forbidden: insufficient permissions");
        }

        next();
    };
};

export { verifyJWT, authorizeRoles };
