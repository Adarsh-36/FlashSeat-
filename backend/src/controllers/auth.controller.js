/*
1.registerUser: Validates username, email, fullName, and password, checks uniqueness, creates the user, and returns 201 Created without password or refreshToken.
2.loginUser: Verifies credentials, generates access + refresh tokens, persists refreshToken, and sets httpOnly cookies while also returning tokens in JSON for API/k6 load-test clients.
3.logoutUser: Clears refreshToken in MongoDB ($unset) and clears auth cookies (verifyJWT protected).
4.getCurrentUser: Returns the authenticated req.user profile.
*/

import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/ApiError.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { User } from "../models/user.model.js";

const registerUser = asyncHandler(async (req, res) => {
    const { fullName, email, username, password } = req.body || {};

    if (
        [fullName, email, username, password].some(
            (field) => typeof field !== "string" || field.trim() === ""
        )
    ) {
        throw new ApiError(400, "All fields are required");
    }

    const normalizedUsername = username.trim().toLowerCase();
    const normalizedEmail = email.trim().toLowerCase();

    const existedUser = await User.findOne({
        $or: [{ username: normalizedUsername }, { email: normalizedEmail }],
    });

    if (existedUser) {
        throw new ApiError(409, "User with given username or email already exists");
    }

    let user;
    try {
        user = await User.create({
            fullName: fullName.trim(),
            email: normalizedEmail,
            password,
            username: normalizedUsername,
        });
    } catch (error) {
        if (error?.code === 11000) {
            throw new ApiError(409, "User with given username or email already exists");
        }
        throw error;
    }

    const createdUser = user.toObject();
    delete createdUser.password;
    delete createdUser.refreshToken;

    return res
        .status(201)
        .json(new ApiResponse(201, createdUser, "User registered successfully"));
});

const cookieOptions = {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
};

const loginUser = asyncHandler(async (req, res) => {
    const { email, username, password } = req.body || {};

    const hasEmail = typeof email === "string" && email.trim() !== "";
    const hasUsername = typeof username === "string" && username.trim() !== "";

    if (!hasEmail && !hasUsername) {
        throw new ApiError(400, "Username or email is required");
    }

    if (typeof password !== "string" || password.trim() === "") {
        throw new ApiError(400, "Password is required");
    }

    const query = [];
    if (hasUsername) query.push({ username: username.trim().toLowerCase() });
    if (hasEmail) query.push({ email: email.trim().toLowerCase() });

    const user = await User.findOne({ $or: query });
    if (!user) {
        throw new ApiError(401, "Invalid user credentials");
    }

    const isPasswordValid = await user.isPasswordCorrect(password);
    if (!isPasswordValid) {
        throw new ApiError(401, "Invalid user credentials");
    }

    const accessToken = user.generateAccessToken();
    const refreshToken = user.generateRefreshToken();

    user.refreshToken = refreshToken;
    await user.save({ validateBeforeSave: false });

    const loggedInUser = user.toObject();
    delete loggedInUser.password;
    delete loggedInUser.refreshToken;

    return res
        .status(200)
        .cookie("accessToken", accessToken, cookieOptions)
        .cookie("refreshToken", refreshToken, cookieOptions)
        .json(
            new ApiResponse(
                200,
                {
                    user: loggedInUser,
                    accessToken,
                    refreshToken,
                },
                "User logged in successfully"
            )
        );
});

const logoutUser = asyncHandler(async (req, res) => {
    if (!req.user?._id) {
        throw new ApiError(401, "Unauthorized request");
    }

    await User.findByIdAndUpdate(
        req.user._id,
        {
            $unset: { refreshToken: 1 },
        },
        { new: true }
    );

    return res
        .status(200)
        .clearCookie("accessToken", cookieOptions)
        .clearCookie("refreshToken", cookieOptions)
        .json(new ApiResponse(200, {}, "User logged out successfully"));
});

const getCurrentUser = asyncHandler(async (req, res) => {
    if (!req.user) {
        throw new ApiError(401, "Unauthorized request");
    }

    return res
        .status(200)
        .json(new ApiResponse(200, req.user, "Current user fetched successfully"));
});

export { registerUser, loginUser, logoutUser, getCurrentUser };
