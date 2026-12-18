import apiClient from "./client";

export const getHealthStatus = async () => {
    try {
        const res = await apiClient.get("/healthcheck");
        return res.data?.data ?? null;
    } catch (err) {
        // Backend returns 503 with the same { services: { mongodb, redis } } payload when degraded
        if (err.statusCode === 503 && err.data) {
            return err.data;
        }
        return {
            status: "down",
            services: {
                mongodb: "down",
                redis: "down",
            },
        };
    }
};
