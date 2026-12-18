import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { useAuth } from "../context/AuthContext";

export default function RegisterPage() {
    const { register, login } = useAuth();
    const navigate = useNavigate();

    const [form, setForm] = useState({
        fullName: "",
        username: "",
        email: "",
        password: "",
    });
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [error, setError] = useState("");

    const handleChange = (field) => (e) => {
        setForm((prev) => ({ ...prev, [field]: e.target.value }));
    };

    const handleSubmit = async (e) => {
        e.preventDefault();
        setIsSubmitting(true);
        setError("");

        try {
            await register(form);
            await login({ identifier: form.email, password: form.password });
            navigate("/", { replace: true });
        } catch (err) {
            setError(err.message || "Registration failed");
        } finally {
            setIsSubmitting(false);
        }
    };

    return (
        <div className="flex min-h-[calc(100vh-3.5rem)] items-center justify-center px-4 py-12">
            <div className="w-full max-w-sm rounded-2xl border border-zinc-800 bg-zinc-900/70 p-6">
                <h1 className="text-xl font-semibold tracking-tight text-zinc-100">
                    Create account
                </h1>
                <p className="mt-1 text-xs text-zinc-400">
                    Join FlashSeat to book seats in high-concurrency drops.
                </p>

                {error && (
                    <div className="mt-4 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">
                        {error}
                    </div>
                )}

                <form onSubmit={handleSubmit} className="mt-5 space-y-3.5">
                    <div>
                        <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                            Full Name
                        </label>
                        <input
                            type="text"
                            required
                            value={form.fullName}
                            onChange={handleChange("fullName")}
                            placeholder="Alex Mercer"
                            className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500/60 focus:outline-none"
                        />
                    </div>

                    <div>
                        <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                            Username
                        </label>
                        <input
                            type="text"
                            required
                            value={form.username}
                            onChange={handleChange("username")}
                            placeholder="alexmercer"
                            className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500/60 focus:outline-none"
                        />
                    </div>

                    <div>
                        <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                            Email
                        </label>
                        <input
                            type="email"
                            required
                            value={form.email}
                            onChange={handleChange("email")}
                            placeholder="alex@example.com"
                            className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500/60 focus:outline-none"
                        />
                    </div>

                    <div>
                        <label className="mb-1.5 block text-xs font-medium text-zinc-300">
                            Password
                        </label>
                        <input
                            type="password"
                            required
                            value={form.password}
                            onChange={handleChange("password")}
                            placeholder="••••••••"
                            className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-500/60 focus:outline-none"
                        />
                    </div>

                    <button
                        type="submit"
                        disabled={isSubmitting}
                        className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-60"
                    >
                        {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" />}
                        Register
                    </button>
                </form>

                <p className="mt-5 text-center text-xs text-zinc-400">
                    Already have an account?{" "}
                    <Link
                        to="/login"
                        className="font-medium text-emerald-400 hover:underline"
                    >
                        Sign in
                    </Link>
                </p>
            </div>
        </div>
    );
}
