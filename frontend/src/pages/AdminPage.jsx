import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Loader2, Plus, Trash2 } from "lucide-react";
import {
    createEvent,
    getEvents,
    updateEventStatus,
} from "../api/events";
import StatusBadge from "../components/StatusBadge";
import { formatDateTime } from "../utils/formatters";

const DEFAULT_SECTIONS = [
    { prefix: "VIP-", count: 10, tier: "VIP", price: 2500 },
    { prefix: "GEN-", count: 20, tier: "GENERAL", price: 1000 },
    { prefix: "BAL-", count: 10, tier: "BALCONY", price: 600 },
];

export default function AdminPage() {
    const [events, setEvents] = useState([]);
    const [isLoading, setIsLoading] = useState(true);
    const [updatingId, setUpdatingId] = useState(null);
    const [error, setError] = useState("");
    const [successMsg, setSuccessMsg] = useState("");

    const [title, setTitle] = useState("");
    const [venue, setVenue] = useState("");
    const [eventDate, setEventDate] = useState("");
    const [status, setStatus] = useState("ACTIVE");
    const [sections, setSections] = useState(DEFAULT_SECTIONS);
    const [isCreating, setIsCreating] = useState(false);

    const loadAllEvents = useCallback(async () => {
        setIsLoading(true);
        setError("");
        try {
            const data = await getEvents({ status: "ALL", page: 1, limit: 50 });
            setEvents(data?.events ?? []);
        } catch (err) {
            setError(err.message || "Failed to load events");
        } finally {
            setIsLoading(false);
        }
    }, []);

    useEffect(() => {
        loadAllEvents();
    }, [loadAllEvents]);

    const handleStatusChange = async (eventId, nextStatus) => {
        setUpdatingId(eventId);
        setError("");
        setSuccessMsg("");
        try {
            const updated = await updateEventStatus(eventId, nextStatus);
            setEvents((prev) =>
                prev.map((ev) => (ev._id === eventId ? updated : ev))
            );
            setSuccessMsg(`Updated event status to ${nextStatus}`);
        } catch (err) {
            setError(err.message || "Failed to update status");
        } finally {
            setUpdatingId(null);
        }
    };

    const handleSectionChange = (idx, field, value) => {
        setSections((prev) =>
            prev.map((sec, i) => (i === idx ? { ...sec, [field]: value } : sec))
        );
    };

    const addSection = () => {
        setSections((prev) => [
            ...prev,
            { prefix: "SEC-", count: 10, tier: "GENERAL", price: 1000 },
        ]);
    };

    const removeSection = (idx) => {
        setSections((prev) => prev.filter((_, i) => i !== idx));
    };

    const handleCreateEvent = async (e) => {
        e.preventDefault();
        setIsCreating(true);
        setError("");
        setSuccessMsg("");

        try {
            const normalizedSections = sections.map((s) => ({
                prefix: s.prefix.trim(),
                count: Number.parseInt(s.count, 10),
                tier: s.tier,
                price: Number(s.price),
            }));

            const created = await createEvent({
                title,
                venue,
                eventDate,
                status,
                sections: normalizedSections,
            });

            setSuccessMsg(
                `Created "${created?.event?.title}" with ${created?.seatsCreated} seats.`
            );
            setTitle("");
            setVenue("");
            setEventDate("");
            setSections(DEFAULT_SECTIONS);
            await loadAllEvents();
        } catch (err) {
            setError(err.message || "Failed to create event");
        } finally {
            setIsCreating(false);
        }
    };

    return (
        <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
            <div className="mb-6 border-b border-zinc-800/80 pb-4">
                <h1 className="text-2xl font-semibold tracking-tight text-zinc-100">
                    Admin Console
                </h1>
                <p className="mt-1 text-sm text-zinc-400">
                    Create events with tiered seat sections and manage live drop windows.
                </p>
            </div>

            {error && (
                <div className="mb-5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-300">
                    {error}
                </div>
            )}

            {successMsg && (
                <div className="mb-5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-300">
                    {successMsg}
                </div>
            )}

            <div className="grid gap-8 lg:grid-cols-12">
                {/* Create Event Form */}
                <form
                    onSubmit={handleCreateEvent}
                    className="space-y-4 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-5 lg:col-span-5"
                >
                    <h2 className="text-base font-semibold text-zinc-100">
                        Create Event
                    </h2>

                    <div>
                        <label className="mb-1 block text-xs font-medium text-zinc-400">
                            Title
                        </label>
                        <input
                            type="text"
                            required
                            value={title}
                            onChange={(e) => setTitle(e.target.value)}
                            placeholder="Coldplay Live — Mumbai"
                            className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-emerald-500/60 focus:outline-none"
                        />
                    </div>

                    <div>
                        <label className="mb-1 block text-xs font-medium text-zinc-400">
                            Venue
                        </label>
                        <input
                            type="text"
                            required
                            value={venue}
                            onChange={(e) => setVenue(e.target.value)}
                            placeholder="DY Patil Stadium"
                            className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-emerald-500/60 focus:outline-none"
                        />
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="mb-1 block text-xs font-medium text-zinc-400">
                                Event Date
                            </label>
                            <input
                                type="datetime-local"
                                required
                                value={eventDate}
                                onChange={(e) => setEventDate(e.target.value)}
                                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 focus:border-emerald-500/60 focus:outline-none"
                            />
                        </div>
                        <div>
                            <label className="mb-1 block text-xs font-medium text-zinc-400">
                                Initial Status
                            </label>
                            <select
                                value={status}
                                onChange={(e) => setStatus(e.target.value)}
                                className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100 focus:border-emerald-500/60 focus:outline-none"
                            >
                                <option value="DRAFT">DRAFT</option>
                                <option value="ACTIVE">ACTIVE</option>
                                <option value="COMPLETED">COMPLETED</option>
                            </select>
                        </div>
                    </div>

                    <div className="pt-1">
                        <div className="mb-2 flex items-center justify-between">
                            <span className="text-xs font-medium text-zinc-300">
                                Seat Sections
                            </span>
                            <button
                                type="button"
                                onClick={addSection}
                                className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400 hover:text-emerald-300"
                            >
                                <Plus className="h-3.5 w-3.5" />
                                Add Section
                            </button>
                        </div>

                        <div className="space-y-2">
                            {sections.map((sec, idx) => (
                                <div
                                    key={idx}
                                    className="grid grid-cols-12 items-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-950/70 p-2"
                                >
                                    <input
                                        type="text"
                                        required
                                        value={sec.prefix}
                                        onChange={(e) =>
                                            handleSectionChange(idx, "prefix", e.target.value)
                                        }
                                        placeholder="VIP-"
                                        className="col-span-3 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 font-mono text-xs text-zinc-100"
                                    />
                                    <input
                                        type="number"
                                        min="1"
                                        required
                                        value={sec.count}
                                        onChange={(e) =>
                                            handleSectionChange(idx, "count", e.target.value)
                                        }
                                        placeholder="Qty"
                                        className="col-span-2 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 font-mono text-xs text-zinc-100"
                                    />
                                    <select
                                        value={sec.tier}
                                        onChange={(e) =>
                                            handleSectionChange(idx, "tier", e.target.value)
                                        }
                                        className="col-span-3 rounded-lg border border-zinc-800 bg-zinc-900 px-1.5 py-1.5 text-xs text-zinc-100"
                                    >
                                        <option value="VIP">VIP</option>
                                        <option value="GENERAL">GENERAL</option>
                                        <option value="BALCONY">BALCONY</option>
                                    </select>
                                    <input
                                        type="number"
                                        min="0"
                                        required
                                        value={sec.price}
                                        onChange={(e) =>
                                            handleSectionChange(idx, "price", e.target.value)
                                        }
                                        placeholder="Price"
                                        className="col-span-3 rounded-lg border border-zinc-800 bg-zinc-900 px-2 py-1.5 font-mono text-xs text-zinc-100"
                                    />
                                    <button
                                        type="button"
                                        disabled={sections.length <= 1}
                                        onClick={() => removeSection(idx)}
                                        className="col-span-1 flex justify-center text-zinc-500 hover:text-rose-400 disabled:opacity-30"
                                    >
                                        <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                </div>
                            ))}
                        </div>
                    </div>

                    <button
                        type="submit"
                        disabled={isCreating}
                        className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-60"
                    >
                        {isCreating && <Loader2 className="h-4 w-4 animate-spin" />}
                        Create Event &amp; Generate Seats
                    </button>
                </form>

                {/* All Events Management */}
                <div className="space-y-3 lg:col-span-7">
                    <h2 className="text-base font-semibold text-zinc-100">
                        All Events ({events.length})
                    </h2>

                    {isLoading ? (
                        <div className="flex min-h-[200px] items-center justify-center">
                            <Loader2 className="h-6 w-6 animate-spin text-emerald-400" />
                        </div>
                    ) : events.length === 0 ? (
                        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/40 p-8 text-center text-sm text-zinc-400">
                            No events created yet.
                        </div>
                    ) : (
                        <div className="space-y-3">
                            {events.map((ev) => (
                                <div
                                    key={ev._id}
                                    className="flex flex-col justify-between gap-4 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-4 sm:flex-row sm:items-center"
                                >
                                    <div className="min-w-0">
                                        <div className="flex items-center gap-2">
                                            <StatusBadge status={ev.status} />
                                            <span className="font-mono text-xs text-zinc-400">
                                                {ev.availableSeats}/{ev.totalSeats} seats
                                            </span>
                                        </div>
                                        <Link
                                            to={`/events/${ev._id}`}
                                            className="mt-1.5 block truncate text-sm font-semibold text-zinc-100 hover:text-emerald-300"
                                        >
                                            {ev.title}
                                        </Link>
                                        <p className="text-xs text-zinc-500">
                                            {ev.venue} · {formatDateTime(ev.eventDate)}
                                        </p>
                                    </div>

                                    <div className="flex shrink-0 items-center gap-1.5">
                                        {["DRAFT", "ACTIVE", "COMPLETED"].map((st) => (
                                            <button
                                                key={st}
                                                type="button"
                                                disabled={
                                                    ev.status === st || updatingId === ev._id
                                                }
                                                onClick={() => handleStatusChange(ev._id, st)}
                                                className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                                                    ev.status === st
                                                        ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                                                        : "border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200"
                                                } disabled:cursor-default`}
                                            >
                                                {st}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
