import apiClient from "./client";

export const reserveSeats = async ({ eventId, seatIds, idempotencyKey }) => {
    const headers = idempotencyKey
        ? { "Idempotency-Key": idempotencyKey }
        : undefined;

    const res = await apiClient.post(
        "/orders/reserve",
        { eventId, seatIds },
        { headers }
    );
    return res.data?.data;
};

export const initiateCheckout = async (orderId, idempotencyKey) => {
    const res = await apiClient.post(
        `/orders/${orderId}/checkout`,
        {},
        {
            headers: {
                "Idempotency-Key": idempotencyKey,
            },
        }
    );

    return {
        ...res.data?.data,
        idempotentReplay:
            String(res.headers?.["x-idempotent-replay"]).toLowerCase() ===
            "true",
    };
};

export const releaseReservation = async (orderId) => {
    const res = await apiClient.post(`/orders/${orderId}/release`, {});
    return res.data?.data;
};

export const getUserOrders = async ({ page = 1, limit = 10, status } = {}) => {
    const params = { page, limit };
    if (status) params.status = status;
    const res = await apiClient.get("/orders", { params });
    return res.data?.data;
};

export const getOrderById = async (orderId) => {
    const res = await apiClient.get(`/orders/${orderId}`);
    return res.data?.data;
};
