import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronRight, Loader2, Ticket } from "lucide-react";
import { getUserOrders } from "../api/orders";
import StatusBadge from "../components/StatusBadge";
import { formatCurrency, formatDateTime } from "../utils/formatters";

export default function OrdersPage() {
    const [orders, setOrders] = useState([]);
    const [pagination, setPagination] = useState({ page: 1, totalPages: 1 });
    const [page, setPage] = useState(1);
    const [isLoading, setIsLoading] = useState(true);
    const [error, setError] = useState("");

    useEffect(() => {
        let active = true;

        const loadOrders = async () => {
            setIsLoading(true);
            setError("");
            try {
                const data = await getUserOrders({ page, limit: 10 });
                if (!active) return;
                setOrders(data?.orders ?? []);
                setPagination(data?.pagination ?? { page: 1, totalPages: 1 });
            } catch (err) {
                if (!active) return;
                setError(err.message || "Failed to load orders");
            } finally {
                if (active) setIsLoading(false);
            }
        };

        loadOrders();
        return () => {
            active = false;
        };
    }, [page]);

    return (
        <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
            <div className="mb-6 border-b border-zinc-800/80 pb-4">
                <h1 className="text-2xl font-semibold tracking-tight text-zinc-100">
                    My Orders
                </h1>
                <p className="mt-1 text-sm text-zinc-400">
                    Track active seat holds, queued checkouts, and confirmed tickets.
                </p>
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
            ) : orders.length === 0 ? (
                <div className="rounded-2xl border border-zinc-800 bg-zinc-900/50 p-12 text-center">
                    <Ticket className="mx-auto h-8 w-8 text-zinc-600" />
                    <p className="mt-3 text-sm font-medium text-zinc-300">
                        No orders yet
                    </p>
                    <Link
                        to="/"
                        className="mt-4 inline-flex rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400"
                    >
                        Browse Events
                    </Link>
                </div>
            ) : (
                <div className="overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/50">
                    <div className="overflow-x-auto">
                        <table className="w-full text-left text-sm">
                            <thead className="border-b border-zinc-800 bg-zinc-900/90 text-xs uppercase tracking-wider text-zinc-500">
                                <tr>
                                    <th className="px-4 py-3 font-medium">Event</th>
                                    <th className="px-4 py-3 font-medium">Seats</th>
                                    <th className="px-4 py-3 font-medium">Amount</th>
                                    <th className="px-4 py-3 font-medium">Status</th>
                                    <th className="px-4 py-3 font-medium">Created</th>
                                    <th className="px-4 py-3 text-right font-medium">
                                        Action
                                    </th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-zinc-800/80">
                                {orders.map((order) => {
                                    const seatLabels = (order.seatIds || [])
                                        .map((s) => s.seatNumber || s)
                                        .join(", ");

                                    return (
                                        <tr
                                            key={order._id}
                                            className="transition hover:bg-zinc-900/80"
                                        >
                                            <td className="px-4 py-3.5">
                                                <div className="font-medium text-zinc-100">
                                                    {order.eventId?.title || "Event"}
                                                </div>
                                                {order.eventId?.venue && (
                                                    <div className="text-xs text-zinc-500">
                                                        {order.eventId.venue}
                                                    </div>
                                                )}
                                            </td>
                                            <td className="px-4 py-3.5 font-mono text-xs text-zinc-300">
                                                {seatLabels || "—"}
                                            </td>
                                            <td className="px-4 py-3.5 font-mono text-xs font-medium text-zinc-200">
                                                {formatCurrency(order.totalAmount)}
                                            </td>
                                            <td className="px-4 py-3.5">
                                                <StatusBadge status={order.status} />
                                            </td>
                                            <td className="px-4 py-3.5 text-xs text-zinc-400">
                                                {formatDateTime(order.createdAt)}
                                            </td>
                                            <td className="px-4 py-3.5 text-right">
                                                <Link
                                                    to={`/orders/${order._id}`}
                                                    className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400 hover:text-emerald-300"
                                                >
                                                    View
                                                    <ChevronRight className="h-3.5 w-3.5" />
                                                </Link>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {pagination.totalPages > 1 && (
                <div className="mt-6 flex items-center justify-center gap-3">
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
