import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Calendar, ChevronRight, Loader2, MapPin, Ticket } from "lucide-react";
import { getEvents } from "../api/events";
import StatusBadge from "../components/StatusBadge";
import { formatDateTime } from "../utils/formatters";

export default function EventsPage() {
    const [events, setEvents] = useState([]);
    const [pagination, setPagination] = useState({ page: 1, totalPages: 1 });
    const [page, setPage] = useState(1);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState("");

    useEffect(() => {
        let active = true;

        const loadEvents = async () => {
            setIsLoading(true);
            setError("");
            try {
                const data = await getEvents({ status: "ACTIVE", page, limit: 12 });
                if (!active) return;
                setEvents(data?.events ?? []);
                setPagination(data?.pagination ?? { page: 1, totalPages: 1 });
            } catch (err) {
                if (!active) return;
                setError(err.message || "Failed to load events");
            } finally {
                if (active) setIsLoading(false);
            }
        };

        loadEvents();
        return () => {
            active = false;
        };
    }, [page]);

    return (
        <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
            <div className="mb-8 flex flex-col justify-between gap-3 border-b border-zinc-800/80 pb-5 sm:flex-row sm:items-end">
                <div>
                    <h1 className="text-2xl font-semibold tracking-tight text-zinc-100">
                        Live Drops &amp; Events
                    </h1>
                    <p className="mt-1 text-sm text-zinc-400">
                        Select an active event to view real-time seat availability and lock tickets.
                    </p>
                </div>
                <span className="inline-flex w-fit items-center gap-2 rounded-full border border-zinc-800 bg-zinc-900 px-3 py-1 font-mono text-xs text-zinc-400">
                    <span className="h-2 w-2 rounded-full bg-emerald-400" />
                    Redis Atomic Seat Locks
                </span>
            </div>

            {error && (
                <div className="mb-6 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
                    {error}
                </div>
            )}

            {isLoading ? (
                <div className="flex min-h-[40vh] items-center justify-center">
                    <Loader2 className="h-6 w-6 animate-spin text-emerald-400" />
                </div>
            ) : events.length === 0 ? (
                <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-12 text-center">
                    <Ticket className="mx-auto h-8 w-8 text-zinc-600" />
                    <p className="mt-3 text-sm font-medium text-zinc-300">
                        No active events right now
                    </p>
                    <p className="mt-1 text-xs text-zinc-500">
                        Check back soon or activate a draft event from the Admin console.
                    </p>
                </div>
            ) : (
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {events.map((event) => {
                        const total = event.totalSeats || 0;
                        const available = event.availableSeats || 0;
                        const pct = total > 0 ? Math.round((available / total) * 100) : 0;

                        return (
                            <Link
                                key={event._id}
                                to={`/events/${event._id}`}
                                className="group flex flex-col justify-between rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5 transition hover:border-emerald-500/40 hover:bg-zinc-900"
                            >
                                <div>
                                    <div className="flex items-start justify-between gap-3">
                                        <StatusBadge status={event.status} />
                                        <span className="rounded-full border border-zinc-800 bg-zinc-950 px-2.5 py-0.5 font-mono text-xs text-zinc-300">
                                            {available} / {total} left
                                        </span>
                                    </div>

                                    <h2 className="mt-4 text-lg font-semibold tracking-tight text-zinc-100 group-hover:text-emerald-300">
                                        {event.title}
                                    </h2>

                                    <div className="mt-3 space-y-1.5 text-xs text-zinc-400">
                                        <div className="flex items-center gap-2">
                                            <MapPin className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                                            <span className="truncate">{event.venue}</span>
                                        </div>
                                        <div className="flex items-center gap-2">
                                            <Calendar className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
                                            <span>{formatDateTime(event.eventDate)}</span>
                                        </div>
                                    </div>
                                </div>

                                <div className="mt-5 border-t border-zinc-800/80 pt-4">
                                    <div className="mb-1.5 flex items-center justify-between text-[11px] text-zinc-400">
                                        <span>Availability</span>
                                        <span className="font-mono">{pct}%</span>
                                    </div>
                                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
                                        <div
                                            className={`h-full rounded-full transition-all ${
                                                pct > 25
                                                    ? "bg-emerald-500"
                                                    : pct > 0
                                                      ? "bg-amber-500"
                                                      : "bg-zinc-600"
                                            }`}
                                            style={{ width: `${pct}%` }}
                                        />
                                    </div>

                                    <div className="mt-4 flex items-center justify-between text-xs font-medium text-emerald-400">
                                        <span>Select seats</span>
                                        <ChevronRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5" />
                                    </div>
                                </div>
                            </Link>
                        );
                    })}
                </div>
            )}

            {pagination.totalPages > 1 && (
                <div className="mt-8 flex items-center justify-center gap-3">
                    <button
                        type="button"
                        disabled={page <= 1}
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                        className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-300 disabled:opacity-40"
                    >
                        Previous
                    </button>
                    <span className="font-mono text-xs text-zinc-400">
                        Page {pagination.page} of {pagination.totalPages}
                    </span>
                    <button
                        type="button"
                        disabled={page >= pagination.totalPages}
                        onClick={() => setPage((p) => p + 1)}
                        className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-300 disabled:opacity-40"
                    >
                        Next
                    </button>
                </div>
            )}
        </div>
    );
}
