import { useEffect, useState } from "react";
import { Link, NavLink, useNavigate } from "react-router-dom";
import { LogOut, Shield, Ticket, Zap } from "lucide-react";
import { useAuth } from "../context/AuthContext";
import { getHealthStatus } from "../api/health";

export default function Navbar() {
    const { user, isAuthenticated, isAdmin, logout } = useAuth();
    const navigate = useNavigate();
    const [health, setHealth] = useState(null);

    useEffect(() => {
        let active = true;

        const pollHealth = async () => {
            const data = await getHealthStatus();
            if (active) setHealth(data);
        };

        pollHealth();
        const timer = setInterval(pollHealth, 30000);
        return () => {
            active = false;
            clearInterval(timer);
        };
    }, []);

    const handleLogout = async () => {
        await logout();
        navigate("/login");
    };

    const mongoUp = health?.services?.mongodb === "up";
    const redisUp = health?.services?.redis === "up";
    const allHealthy = mongoUp && redisUp;

    const navLinkClass = ({ isActive }) =>
        `rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
            isActive
                ? "bg-zinc-800 text-zinc-100"
                : "text-zinc-400 hover:bg-zinc-900 hover:text-zinc-200"
        }`;

    return (
        <header className="sticky top-0 z-40 border-b border-zinc-800/80 bg-zinc-950/85 backdrop-blur-md">
            <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
                <div className="flex items-center gap-6">
                    <Link
                        to="/"
                        className="flex items-center gap-2 text-base font-semibold tracking-tight text-zinc-100"
                    >
                        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30">
                            <Zap className="h-4 w-4" />
                        </span>
                        <span>FlashSeat</span>
                    </Link>

                    <nav className="flex items-center gap-1">
                        <NavLink to="/" end className={navLinkClass}>
                            Events
                        </NavLink>
                        {isAuthenticated && (
                            <NavLink to="/orders" className={navLinkClass}>
                                <span className="inline-flex items-center gap-1.5">
                                    <Ticket className="h-3.5 w-3.5" />
                                    My Orders
                                </span>
                            </NavLink>
                        )}
                        {isAdmin && (
                            <NavLink to="/admin" className={navLinkClass}>
                                <span className="inline-flex items-center gap-1.5 text-amber-300">
                                    <Shield className="h-3.5 w-3.5" />
                                    Admin
                                </span>
                            </NavLink>
                        )}
                    </nav>
                </div>

                <div className="flex items-center gap-3">
                    {/* Live MongoDB & Redis health indicator */}
                    <div
                        title={`MongoDB: ${health?.services?.mongodb ?? "checking"} | Redis: ${health?.services?.redis ?? "checking"}`}
                        className="hidden items-center gap-2 rounded-full border border-zinc-800 bg-zinc-900/90 px-2.5 py-1 text-[11px] font-mono text-zinc-400 sm:flex"
                    >
                        <span
                            className={`h-2 w-2 rounded-full ${
                                health === null
                                    ? "animate-pulse bg-zinc-500"
                                    : allHealthy
                                      ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]"
                                      : "bg-rose-400 shadow-[0_0_8px_rgba(251,113,133,0.7)]"
                            }`}
                        />
                        <span>
                            DB:{mongoUp ? "up" : "down"} · Redis:
                            {redisUp ? "up" : "down"}
                        </span>
                    </div>

                    {isAuthenticated ? (
                        <div className="flex items-center gap-2.5">
                            <span className="hidden text-xs text-zinc-400 md:inline">
                                @{user?.username}
                            </span>
                            <button
                                type="button"
                                onClick={handleLogout}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-100"
                            >
                                <LogOut className="h-3.5 w-3.5" />
                                Logout
                            </button>
                        </div>
                    ) : (
                        <div className="flex items-center gap-2">
                            <Link
                                to="/login"
                                className="rounded-lg px-3 py-1.5 text-xs font-medium text-zinc-300 transition hover:bg-zinc-900 hover:text-zinc-100"
                            >
                                Login
                            </Link>
                            <Link
                                to="/register"
                                className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400"
                            >
                                Register
                            </Link>
                        </div>
                    )}
                </div>
            </div>
        </header>
    );
}
