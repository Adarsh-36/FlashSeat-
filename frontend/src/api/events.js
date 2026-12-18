import apiClient from "./client";

export const getEvents = async ({
    status = "ACTIVE",
    page = 1,
    limit = 10,
} = {}) => {
    const res = await apiClient.get("/events", {
        params: { status, page, limit },
    });
    return res.data?.data;
};

export const getEventById = async (eventId) => {
    const res = await apiClient.get(`/events/${eventId}`);
    return res.data?.data;
};

export const createEvent = async ({
    title,
    venue,
    eventDate,
    status = "DRAFT",
    sections,
}) => {
    const res = await apiClient.post("/events", {
        title,
        venue,
        eventDate,
        status,
        sections,
    });
    return res.data?.data;
};

export const updateEventStatus = async (eventId, status) => {
    const res = await apiClient.patch(`/events/${eventId}/status`, { status });
    return res.data?.data;
};
