const STATUS_STYLES = {
    PENDING: "border-amber-500/30 bg-amber-500/10 text-amber-300",
    PROCESSING: "border-sky-500/30 bg-sky-500/10 text-sky-300",
    CONFIRMED: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
    FAILED: "border-rose-500/30 bg-rose-500/10 text-rose-300",
    EXPIRED: "border-zinc-700 bg-zinc-800/80 text-zinc-400",
    ACTIVE: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
    DRAFT: "border-zinc-700 bg-zinc-800/80 text-zinc-300",
    COMPLETED: "border-indigo-500/30 bg-indigo-500/10 text-indigo-300",
    VIP: "border-amber-500/30 bg-amber-500/10 text-amber-300",
    GENERAL: "border-zinc-700 bg-zinc-800/70 text-zinc-300",
    BALCONY: "border-cyan-500/30 bg-cyan-500/10 text-cyan-300",
};

export default function StatusBadge({ status, className = "" }) {
    const normalized = String(status || "").toUpperCase();
    const style =
        STATUS_STYLES[normalized] ||
        "border-zinc-700 bg-zinc-800 text-zinc-300";

    return (
        <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium tracking-wide ${style} ${className}`}
        >
            {normalized === "PROCESSING" && (
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-sky-400" />
            )}
            {normalized === "PENDING" && (
                <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
            )}
            {normalized === "CONFIRMED" && (
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            )}
            {normalized}
        </span>
    );
}
