import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import {
    AlertCircle,
    ArrowLeft,
    CheckCircle2,
    Clock,
    CopyCheck,
    KeyRound,
    Loader2,
    RefreshCw,
    Unlock,
    XCircle,
} from "lucide-react";
import {
    getOrderById,
    initiateCheckout,
    releaseReservation,
} from "../api/orders";
import StatusBadge from "../components/StatusBadge";
import {
    formatCurrency,
    formatDateTime,
    generateIdempotencyKey,
    getOrderLockExpiry,
} from "../utils/formatters";

const TERMINAL_STATUSES = new Set(["CONFIRMED", "FAILED", "EXPIRED"]);

export default function OrderCheckoutPage() {
    const { orderId } = useParams();
    const location = useLocation();
    const navigate = useNavigate();

    const [order, setOrder] = useState(null);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState("");
    const [isPaying, setIsPaying] = useState(false);
    const [isReleasing, setIsReleasing] = useState(false);
    const [jobInfo, setJobInfo] = useState(null);
    const [idempotentReplay, setIdempotentReplay] = useState(false);

    // Keep one stable Idempotency-Key per checkout view so repeated clicks safely test replay
    const [checkoutKey] = useState(() => generateIdempotencyKey("chk"));

    const lockExpiresAt =
        location.state?.lockExpiresAt ||
        getOrderLockExpiry(orderId) ||
        order?.seatIds?.[0]?.lockExpiresAt;
    const [secondsLeft, setSecondsLeft] = useState(null);

    const fetchOrder = useCallback(async () => {
        try {
            const data = await getOrderById(orderId);
            setOrder(data);
            return data;
        } catch (err) {
            setError(err.message || "Failed to fetch order");
            return null;
        } finally {
            setIsLoading(false);
        }
    }, [orderId]);

    useEffect(() => {
        fetchOrder();
    }, [fetchOrder]);

    // Live countdown while PENDING
    useEffect(() => {
        if (!lockExpiresAt || order?.status !== "PENDING") {
            setSecondsLeft(null);
            return;
        }

        const updateTimer = () => {
            const diff = Math.max(
                0,
                Math.floor((new Date(lockExpiresAt).getTime() - Date.now()) / 1000)
            );
            setSecondsLeft(diff);
        };

        updateTimer();
        const timer = setInterval(updateTimer, 1000);
        return () => clearInterval(timer);
    }, [lockExpiresAt, order?.status]);

    // Poll every 1000ms while order is PROCESSING
    useEffect(() => {
        if (order?.status !== "PROCESSING") return;

        const poller = setInterval(async () => {
            const updated = await fetchOrder();
            if (updated && TERMINAL_STATUSES.has(updated.status)) {
                clearInterval(poller);
            }
        }, 1000);

        return () => clearInterval(poller);
    }, [order?.status, fetchOrder]);

    const handlePayNow = async () => {
        setIsPaying(true);
        setError("");
        try {
            const res = await initiateCheckout(orderId, checkoutKey);
            setJobInfo(res);
            if (res.idempotentReplay) {
                setIdempotentReplay(true);
            }
            await fetchOrder();
        } catch (err) {
            setError(err.message || "Checkout request failed");
            await fetchOrder();
        } finally {
            setIsPaying(false);
        }
    };

    const handleRelease = async () => {
        setIsReleasing(true);
        setError("");
        try {
            await releaseReservation(orderId);
            const targetEventId = order?.eventId?._id || order?.eventId;
            if (targetEventId) {
                navigate(`/events/${targetEventId}`);
            } else {
                await fetchOrder();
            }
        } catch (err) {
            setError(err.message || "Failed to release reservation");
        } finally {
            setIsReleasing(false);
        }
    };

    if (isLoading) {
        return (
            <div className="flex min-h-[60vh] items-center justify-center">
                <Loader2 className="h-6 w-6 animate-spin text-emerald-400" />
            </div>
        );
    }

    if (!order) {
        return (
            <div className="mx-auto max-w-2xl px-4 py-12 text-center">
                <p className="text-sm text-rose-300">{error || "Order not found."}</p>
                <Link
                    to="/orders"
                    className="mt-4 inline-flex items-center gap-1.5 text-xs text-emerald-400 hover:underline"
                >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    Back to My Orders
                </Link>
            </div>
        );
    }

    const minutes =
        secondsLeft !== null ? String(Math.floor(secondsLeft / 60)).padStart(2, "0") : null;
    const secs =
        secondsLeft !== null ? String(secondsLeft % 60).padStart(2, "0") : null;

    return (
        <div className="mx-auto max-w-2xl px-4 py-8 sm:px-6">
            <Link
                to="/orders"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 transition hover:text-zinc-200"
            >
                <ArrowLeft className="h-3.5 w-3.5" />
                My Orders
            </Link>

            <div className="mt-4 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-6">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-800 pb-5">
                    <div>
                        <p className="font-mono text-xs text-zinc-500">
                            ORDER #{order._id}
                        </p>
                        <h1 className="mt-1 text-xl font-semibold text-zinc-100">
                            {order.eventId?.title || "Event Reservation"}
                        </h1>
                        {order.eventId?.venue && (
                            <p className="mt-1 text-xs text-zinc-400">
                                {order.eventId.venue} · {formatDateTime(order.eventId.eventDate)}
                            </p>
                        )}
                    </div>
                    <StatusBadge status={order.status} />
                </div>

                {/* Live Hold Countdown when PENDING */}
                {order.status === "PENDING" && (
                    <div className="mt-5 flex items-center justify-between rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3">
                        <div className="flex items-center gap-2.5 text-xs text-amber-200">
                            <Clock className="h-4 w-4 text-amber-400" />
                            <span>
                                {secondsLeft === 0
                                    ? "Seat lock TTL expired — reaper will release shortly"
                                    : "Redis seat lock active"}
                            </span>
                        </div>
                        {minutes !== null && (
                            <span className="font-mono text-base font-semibold text-amber-300">
                                {minutes}:{secs}
                            </span>
                        )}
                    </div>
                )}

                {/* Polling Indicator when PROCESSING */}
                {order.status === "PROCESSING" && (
                    <div className="mt-5 flex items-center justify-between rounded-xl border border-sky-500/30 bg-sky-500/10 px-4 py-3.5">
                        <div className="flex items-center gap-3">
                            <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
                            <div>
                                <p className="text-xs font-medium text-sky-200">
                                    Processing payment via BullMQ worker...
                                </p>
                                <p className="mt-0.5 font-mono text-[11px] text-sky-300/80">
                                    Polling GET /orders/{order._id.slice(-6)} every 1000ms
                                    {jobInfo?.jobId ? ` · Job #${jobInfo.jobId}` : ""}
                                </p>
                            </div>
                        </div>
                        <RefreshCw className="h-3.5 w-3.5 animate-spin text-sky-400/70" />
                    </div>
                )}

                {/* Final Outcome Banners */}
                {order.status === "CONFIRMED" && (
                    <div className="mt-5 flex items-start gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3.5 text-emerald-200">
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                        <div className="text-xs">
                            <p className="font-semibold">Booking Confirmed</p>
                            <p className="mt-0.5 text-emerald-200/80">
                                Seats are permanently marked SOLD in MongoDB and Redis locks have been finalized.
                            </p>
                        </div>
                    </div>
                )}

                {(order.status === "FAILED" || order.status === "EXPIRED") && (
                    <div className="mt-5 flex items-start gap-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3.5 text-rose-200">
                        <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                        <div className="text-xs">
                            <p className="font-semibold">Order {order.status}</p>
                            <p className="mt-0.5 text-rose-200/80">
                                {order.failureReason ||
                                    "This reservation did not complete and seats were returned to inventory."}
                            </p>
                        </div>
                    </div>
                )}

                {idempotentReplay && (
                    <div className="mt-4 flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-300">
                        <CopyCheck className="h-4 w-4 shrink-0" />
                        <span>
                            <code className="font-mono font-semibold">X-Idempotent-Replay: true</code> — Duplicate checkout safely returned cached 202 response without double-charging.
                        </span>
                    </div>
                )}

                {error && (
                    <div className="mt-4 flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-300">
                        <AlertCircle className="h-4 w-4 shrink-0" />
                        <span>{error}</span>
                    </div>
                )}

                {/* Seat List */}
                <div className="mt-6">
                    <h2 className="text-xs font-medium uppercase tracking-wider text-zinc-500">
                        Reserved Seats
                    </h2>
                    <div className="mt-2.5 divide-y divide-zinc-800/80 rounded-xl border border-zinc-800 bg-zinc-950/60">
                        {(order.seatIds || []).map((seat) => (
                            <div
                                key={seat._id || seat}
                                className="flex items-center justify-between px-4 py-2.5 text-sm"
                            >
                                <div className="flex items-center gap-2.5">
                                    <span className="font-mono font-medium text-zinc-100">
                                        {seat.seatNumber || seat}
                                    </span>
                                    {seat.tier && <StatusBadge status={seat.tier} />}
                                </div>
                                <span className="font-mono text-xs text-zinc-300">
                                    {seat.price !== undefined
                                        ? formatCurrency(seat.price)
                                        : "—"}
                                </span>
                            </div>
                        ))}
                    </div>
                </div>

                {/* Concurrency & Idempotency Metadata */}
                <div className="mt-5 rounded-xl border border-zinc-800/80 bg-zinc-950/50 p-3.5 text-xs">
                    <div className="flex items-center justify-between gap-2 text-zinc-400">
                        <span className="inline-flex items-center gap-1.5">
                            <KeyRound className="h-3.5 w-3.5 text-zinc-500" />
                            Checkout Idempotency-Key
                        </span>
                        <code className="truncate font-mono text-[11px] text-zinc-300">
                            {checkoutKey}
                        </code>
                    </div>
                    <div className="mt-2 flex items-center justify-between border-t border-zinc-800/70 pt-2.5">
                        <span className="text-zinc-400">Total Amount</span>
                        <span className="font-mono text-lg font-semibold text-zinc-100">
                            {formatCurrency(order.totalAmount)}
                        </span>
                    </div>
                </div>

                {/* Actions */}
                {order.status === "PENDING" && (
                    <div className="mt-6 flex flex-col gap-3 sm:flex-row">
                        <button
                            type="button"
                            disabled={isPaying || isReleasing || secondsLeft === 0}
                            onClick={handlePayNow}
                            className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
                        >
                            {isPaying && <Loader2 className="h-4 w-4 animate-spin" />}
                            Pay Now
                        </button>
                        <button
                            type="button"
                            disabled={isPaying || isReleasing}
                            onClick={handleRelease}
                            className="inline-flex items-center justify-center gap-2 rounded-xl border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-sm font-medium text-zinc-300 transition hover:border-zinc-600 hover:bg-zinc-800 disabled:opacity-50"
                        >
                            {isReleasing ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                                <Unlock className="h-4 w-4" />
                            )}
                            Release Hold
                        </button>
                    </div>
                )}

                {order.status === "PROCESSING" && (
                    <div className="mt-5 flex justify-end">
                        <button
                            type="button"
                            onClick={handlePayNow}
                            disabled={isPaying}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-[11px] font-medium text-zinc-400 transition hover:border-zinc-700 hover:text-zinc-200"
                        >
                            Test Idempotent Replay (Re-submit same key)
                        </button>
                    </div>
                )}
            </div>
        </div>
    );
}
