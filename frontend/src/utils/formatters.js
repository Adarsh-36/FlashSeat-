export const formatCurrency = (amount) => {
    const numeric = Number(amount ?? 0);
    return new Intl.NumberFormat("en-IN", {
        style: "currency",
        currency: "INR",
        maximumFractionDigits: 0,
    }).format(Number.isFinite(numeric) ? numeric : 0);
};

export const formatDateTime = (value) => {
    if (!value) return "—";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "—";
    return new Intl.DateTimeFormat("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
    }).format(date);
};

export const generateIdempotencyKey = (prefix = "fs") => {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return `${prefix}_${crypto.randomUUID()}`;
    }
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
};

const LOCK_STORAGE_PREFIX = "flashseat_lock_exp_";

export const saveOrderLockExpiry = (orderId, lockExpiresAt) => {
    if (!orderId || !lockExpiresAt) return;
    try {
        sessionStorage.setItem(
            `${LOCK_STORAGE_PREFIX}${orderId}`,
            String(lockExpiresAt)
        );
    } catch {
        // Ignore storage errors
    }
};

export const getOrderLockExpiry = (orderId) => {
    if (!orderId) return null;
    try {
        return sessionStorage.getItem(`${LOCK_STORAGE_PREFIX}${orderId}`);
    } catch {
        return null;
    }
};
