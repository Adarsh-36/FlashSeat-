import apiClient, { setStoredAccessToken } from "./client";

export const registerUser = async ({ fullName, email, username, password }) => {
    const res = await apiClient.post("/auth/register", {
        fullName,
        email,
        username,
        password,
    });
    return res.data?.data;
};

export const loginUser = async ({ identifier, password }) => {
    const trimmed = identifier.trim();
    const payload = trimmed.includes("@")
        ? { email: trimmed, password }
        : { username: trimmed, password };

    const res = await apiClient.post("/auth/login", payload);
    const data = res.data?.data;
    if (data?.accessToken) {
        setStoredAccessToken(data.accessToken);
    }
    return data;
};

export const logoutUser = async () => {
    try {
        await apiClient.post("/auth/logout");
    } finally {
        setStoredAccessToken(null);
    }
};

export const getCurrentUser = async () => {
    const res = await apiClient.get("/auth/me");
    return res.data?.data;
};
