import axios from "axios";

const TOKEN_STORAGE_KEY = "flashseat_access_token";

export const API_BASE_URL =
    import.meta.env.VITE_API_BASE_URL || "http://localhost:8000/api/v1";

export class ApiClientError extends Error {
    constructor({
        message = "Something went wrong",
        statusCode = 500,
        code = null,
        errors = [],
        data = null,
    }) {
        super(message);
        this.name = "ApiClientError";
        this.success = false;
        this.statusCode = statusCode;
        this.code = code;
        this.errors = errors;
        this.data = data;
    }
}

export const getStoredAccessToken = () => {
    try {
        return localStorage.getItem(TOKEN_STORAGE_KEY);
    } catch {
        return null;
    }
};

export const setStoredAccessToken = (token) => {
    try {
        if (token) {
            localStorage.setItem(TOKEN_STORAGE_KEY, token);
        } else {
            localStorage.removeItem(TOKEN_STORAGE_KEY);
        }
    } catch {
        // Ignore storage errors in restricted environments
    }
};

const apiClient = axios.create({
    baseURL: API_BASE_URL,
    withCredentials: true,
    timeout: 15000,
    headers: {
        "Content-Type": "application/json",
    },
});

apiClient.interceptors.request.use(
    (config) => {
        const token = getStoredAccessToken();
        if (token && !config.headers.Authorization) {
            config.headers.Authorization = `Bearer ${token}`;
        }
        return config;
    },
    (error) => Promise.reject(error)
);

apiClient.interceptors.response.use(
    (response) => response,
    (error) => {
        if (error.response) {
            const { status, data } = error.response;
            const normalized = new ApiClientError({
                message:
                    data?.message ||
                    error.message ||
                    `Request failed with status ${status}`,
                statusCode: data?.statusCode ?? status ?? 500,
                code: data?.code ?? null,
                errors: Array.isArray(data?.errors) ? data.errors : [],
                data: data?.data ?? null,
            });
            return Promise.reject(normalized);
        }

        if (error.request) {
            return Promise.reject(
                new ApiClientError({
                    message:
                        "Cannot reach FlashSeat API. Verify the backend server is running.",
                    statusCode: 0,
                    code: "NETWORK_ERROR",
                })
            );
        }

        return Promise.reject(
            new ApiClientError({
                message: error.message || "Unexpected client error",
                statusCode: 500,
            })
        );
    }
);

export default apiClient;
