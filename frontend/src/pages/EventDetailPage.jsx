import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
    AlertTriangle,
    ArrowLeft,
    Calendar,
    KeyRound,
    Loader2,
    Lock,
    MapPin,
    RefreshCw,
} from "lucide-react";
import { getEventById } from "../api/events";
import { reserveSeats } from "../api/orders";
import { useAuth } from "../context/AuthContext";
import StatusBadge from "../components/StatusBadge";
import {
    formatCurrency,
    formatDateTime,
    generateIdempotencyKey,
    saveOrderLockExpiry,
} from "../utils/formatters";

const TIER_ORDER = ["VIP", "GENERAL", "BALCONY"];

export default function EventDetailPage() {
    const { eventId } = useParams();
    const navigate = useNavigate();
    const { isAuthenticated } = useAuth();

    const [event, setEvent] = useState(null);
    const [seats, setSeats] = useState([]);
    const [selectedIds, setSelectedIds] = useState([]);
    const [isLoading, setIsLoading] = useState(true);
    const [isRefreshing, setIsRefreshing] = useState(false);
    const [isReserving, setIsReserving] = useState(false);
    const [error, setError] = useState("");
    const [conflictAlert, setConflictAlert] = useState(null);

    const fetchSeatMap = useCallback(
        async ({ silent = false } = {}) => {
            if (silent) {
                setIsRefreshing(true);
            } else {
                setIsLoading(true);
            }
            setError("");

            try {
                const data = await getEventById(eventId);
                setEvent(data?.event ?? null);
                setSeats(data?.seats ?? []);
                // Prune any selected seats that are no longer AVAILABLE
                const availableSet = new Set(
                    (data?.seats ?? [])
                        .filter((s) => s.status === "AVAILABLE")
                        .map((s) => s._id)
                );
                setSelectedIds((prev) => prev.filter((id) => availableSet.has(id)));
            } catch (err) {
                setError(err.message || "Failed to load event seat map");
            } finally {
                setIsLoading(false);
                setIsRefreshing(false);
            }
        },
        [eventId]
    );

    useEffect(() => {
        fetchSeatMap();
    }, [fetchSeatMap]);

    const groupedSeats = useMemo(() => {
        const groups = { VIP: [], GENERAL: [], BALCONY: [] };
        for (const seat of seats) {
            const tier = TIER_ORDER.includes(seat.tier) ? seat.tier : "GENERAL";
            groups[tier].push(seat);
        }
        return TIER_ORDER.filter((t) => groups[t].length > 0).map((tier) => {
            const sortedSeats = [...groups[tier]].sort((a, b) =>
                String(a.seatNumber).localeCompare(String(b.seatNumber), undefined, {
                    numeric: true,
                    sensitivity: "base",
                })
            );
            return {
                tier,
                seats: sortedSeats,
                price: sortedSeats[0]?.price ?? 0,
            };
        });
    }, [seats]);

    const selectedSeats = useMemo(() => {
        const selectedSet = new Set(selectedIds);
        return seats.filter((s) => selectedSet.has(s._id));
    }, [seats, selectedIds]);

    const totalAmount = useMemo(
        () => selectedSeats.reduce((sum, s) => sum + Number(s.price || 0), 0),
        [selectedSeats]
    );

    const toggleSeat = (seat) => {
        if (seat.status !== "AVAILABLE") return;
        setConflictAlert(null);
        setSelectedIds((prev) =>
            prev.includes(seat._id)
                ? prev.filter((id) => id !== seat._id)
                : [...prev, seat._id]
        );
    };

    const handleReserve = async () => {
        if (selectedIds.length === 0) return;

        if (!isAuthenticated) {
            navigate("/login", {
                state: { from: { pathname: `/events/${eventId}` } },
            });
            return;
        }

        setIsReserving(true);
        setConflictAlert(null);
        setError("");

        const idempotencyKey = generateIdempotencyKey("res");

        try {
            const data = await reserveSeats({
                eventId,
                seatIds: selectedIds,
                idempotencyKey,
            });
            const orderId = data?.order?._id;
            const lockExpiresAt = data?.lockExpiresAt;

            if (orderId && lockExpiresAt) {
                saveOrderLockExpiry(orderId, lockExpiresAt);
            }

            navigate(`/orders/${orderId}`, {
                state: { lockExpiresAt },
            });
        } catch (err) {
            if (err.statusCode === 409) {
                setConflictAlert({
                    code: err.code || "SEAT_CONFLICT",
                    message:
                        err.message ||
                        "One or more selected seats were locked by another user.",
                });
                await fetchSeatMap({ silent: true });
            } else {
                setError(err.message || "Failed to reserve seats");
            }
        } finally {
            setIsReserving(false);
        }
    };

    if (isLoading) {
        return (
            <div className="flex min-h-[60vh] items-center justify-center">
                <Loader2 className="h-6 w-6 animate-spin text-emerald-400" />
            </div>
        );
    }

    if (!event) {
        return (
            <div className="mx-auto max-w-4xl px-4 py-12 text-center">
                <p className="text-sm text-rose-300">
                    {error || "Event not found."}
                </p>
                <Link
                    to="/"
                    className="mt-4 inline-flex items-center gap-1.5 text-xs text-emerald-400 hover:underline"
                >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    Back to events
                </Link>
            </div>
        );
    }

    return (
        <div className="mx-auto max-w-6xl px-4 pb-32 pt-6 sm:px-6">
            <Link
                to="/"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 transition hover:text-zinc-200"
            >
                <ArrowLeft className="h-3.5 w-3.5" />
                All Events
            </Link>

            {/* Event Header */}
            <div className="mt-4 flex flex-col justify-between gap-4 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5 sm:flex-row sm:items-center">
                <div>
                    <div className="flex items-center gap-2.5">
                        <StatusBadge status={event.status} />
                        <span className="font-mono text-xs text-zinc-400">
                            {event.availableSeats} / {event.totalSeats} available
                        </span>
                    </div>
                    <h1 className="mt-2 text-2xl font-semibold tracking-tight text-zinc-100">
                        {event.title}
                    </h1>
                    <div className="mt-2 flex flex-wrap items-center gap-4 text-xs text-zinc-400">
                        <span className="inline-flex items-center gap-1.5">
                            <MapPin className="h-3.5 w-3.5 text-zinc-500" />
                            {event.venue}
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                            <Calendar className="h-3.5 w-3.5 text-zinc-500" />
                            {formatDateTime(event.eventDate)}
                        </span>
                    </div>
                </div>

                <button
                    type="button"
                    onClick={() => fetchSeatMap({ silent: true })}
                    disabled={isRefreshing}
                    className="inline-flex w-fit items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs font-medium text-zinc-300 transition hover:border-zinc-700 hover:text-zinc-100 disabled:opacity-50"
                >
                    <RefreshCw
                        className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin text-emerald-400" : ""}`}
                    />
                    Refresh Map
                </button>
            </div>

            {/* 409 Conflict Inline Alert */}
            {conflictAlert && (
                <div className="mt-4 flex items-start gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-200">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                    <div className="flex-1">
                        <div className="flex items-center gap-2">
                            <span className="font-semibold">409 Conflict</span>
                            <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[11px] text-amber-300">
                                {conflictAlert.code}
                            </span>
                        </div>
                        <p className="mt-1 text-xs text-amber-200/90">
                            {conflictAlert.message} The seat map has been refreshed with the latest lock states.
                        </p>
                    </div>
                </div>
            )}

            {error && (
                <div className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
                    {error}
                </div>
            )}

            {/* Legend */}
            <div className="mt-6 flex flex-wrap items-center gap-5 rounded-xl border border-zinc-800/80 bg-zinc-900/40 px-4 py-3 text-xs text-zinc-400">
                <span className="flex items-center gap-2">
                    <span className="h-3.5 w-3.5 rounded border border-zinc-700 bg-zinc-900" />
                    Available
                </span>
                <span className="flex items-center gap-2">
                    <span className="h-3.5 w-3.5 rounded border border-emerald-400 bg-emerald-500/25" />
                    Selected
                </span>
                <span className="flex items-center gap-2">
                    <span className="h-3.5 w-3.5 rounded border border-amber-500/40 bg-amber-500/15" />
                    Locked (TTL)
                </span>
                <span className="flex items-center gap-2">
                    <span className="h-3.5 w-3.5 rounded border border-zinc-800 bg-zinc-800/60 opacity-50" />
                    Sold
                </span>
            </div>

            {/* Stage Indicator */}
            <div className="mt-6 rounded-t-xl border border-b-0 border-zinc-800 bg-zinc-900/50 py-2 text-center font-mono text-[11px] uppercase tracking-[0.25em] text-zinc-500">
                Stage / Main Arena
            </div>

            {/* Tiered Seat Grid */}
            <div className="space-y-6 rounded-b-xl border border-zinc-800 bg-zinc-950/60 p-5">
                {groupedSeats.map((group) => (
                    <section key={group.tier}>
                        <div className="mb-3 flex items-center justify-between border-b border-zinc-800/70 pb-2">
                            <div className="flex items-center gap-2.5">
                                <StatusBadge status={group.tier} />
                                <span className="font-mono text-xs text-zinc-400">
                                    {group.seats.filter((s) => s.status === "AVAILABLE").length} /{" "}
                                    {group.seats.length} open
                                </span>
                            </div>
                            <span className="font-mono text-sm font-medium text-zinc-200">
                                {formatCurrency(group.price)}
                            </span>
                        </div>

                        <div className="grid grid-cols-4 gap-2 sm:grid-cols-6 md:grid-cols-10">
                            {group.seats.map((seat) => {
                                const isSelected = selectedIds.includes(seat._id);
                                const isAvailable = seat.status === "AVAILABLE";
                                const isLocked = seat.status === "LOCKED";
                                const isSold = seat.status === "SOLD";

                                let seatClass =
                                    "border-zinc-700/80 bg-zinc-900 text-zinc-200 hover:border-emerald-500/60 hover:bg-zinc-800";
                                if (isSelected) {
                                    seatClass =
                                        "border-emerald-400 bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/50";
                                } else if (isLocked) {
                                    seatClass =
                                        "cursor-not-allowed border-amber-500/30 bg-amber-500/10 text-amber-300/70";
                                } else if (isSold) {
                                    seatClass =
                                        "cursor-not-allowed border-zinc-800 bg-zinc-900/30 text-zinc-600 line-through";
                                }

                                return (
                                    <button
                                        key={seat._id}
                                        type="button"
                                        disabled={!isAvailable}
                                        onClick={() => toggleSeat(seat)}
                                        title={`${seat.seatNumber} (${seat.tier}) — ${formatCurrency(seat.price)} — ${seat.status}`}
                                        className={`flex h-10 items-center justify-center gap-1 rounded-lg border font-mono text-xs font-medium transition ${seatClass}`}
                                    >
                                        {isLocked && <Lock className="h-3 w-3 shrink-0" />}
                                        <span className="truncate">{seat.seatNumber}</span>
                                    </button>
                                );
                            })}
                        </div>
                    </section>
                ))}
            </div>

            {/* Sticky Bottom Bar */}
            <div className="fixed inset-x-0 bottom-0 z-30 border-t border-zinc-800 bg-zinc-950/95 backdrop-blur-md">
                <div className="mx-auto flex max-w-6xl flex-col justify-between gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:px-6">
                    <div className="min-w-0">
                        {selectedSeats.length > 0 ? (
                            <>
                                <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-300">
                                    <span className="font-medium text-zinc-100">
                                        {selectedSeats.length}{" "}
                                        {selectedSeats.length === 1 ? "seat" : "seats"} selected:
                                    </span>
                                    <span className="truncate font-mono text-emerald-300">
                                        {selectedSeats.map((s) => s.seatNumber).join(", ")}
                                    </span>
                                </div>
                                <div className="mt-1 flex items-center gap-2 text-[11px] text-zinc-500">
                                    <KeyRound className="h-3 w-3" />
                                    <span>
                                        Sends UUID <code className="text-zinc-400">Idempotency-Key</code> &amp; acquires atomic Redis Lua lock
                                    </span>
                                </div>
                            </>
                        ) : (
                            <p className="text-xs text-zinc-400">
                                Click any available seat above to start a time-bound hold.
                            </p>
                        )}
                    </div>

                    <div className="flex items-center justify-between gap-4 sm:justify-end">
                        <div className="text-right">
                            <div className="text-[11px] uppercase tracking-wider text-zinc-500">
                                Total
                            </div>
                            <div className="font-mono text-lg font-semibold text-zinc-100">
                                {formatCurrency(totalAmount)}
                            </div>
                        </div>

                        <button
                            type="button"
                            disabled={selectedIds.length === 0 || isReserving || event.status !== "ACTIVE"}
                            onClick={handleReserve}
                            className="inline-flex items-center gap-2 rounded-xl bg-emerald-500 px-5 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:bg-zinc-800 disabled:text-zinc-500"
                        >
                            {isReserving && <Loader2 className="h-4 w-4 animate-spin" />}
                            {isAuthenticated ? "Reserve Seats" : "Login to Reserve"}
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
}
