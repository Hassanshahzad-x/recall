import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../lib/api";
import { useMe, useSetSession } from "../lib/auth";
import { Logo, Spinner } from "../components/ui";

export function Auth({ mode }: { mode: "login" | "signup" }) {
  const { data: user } = useMe();
  const setSession = useSetSession();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = params.get("next")?.startsWith("/app") ? params.get("next")! : "/app/ask";
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (user && !user.is_demo) return <Navigate to={next} replace />;

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const email = String(f.get("email"));
    const password = String(f.get("password"));
    setBusy(true);
    setError(null);
    try {
      const u = mode === "login" ? await api.login(email, password) : await api.register(String(f.get("name")), email, password);
      setSession(u);
      navigate(mode === "signup" ? "/app/library" : next, { replace: true });
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };

  const isLogin = mode === "login";
  return (
    <div className="flex min-h-screen flex-col items-center justify-center px-5 py-12">
      <Link to="/" className="mb-10">
        <Logo />
      </Link>
      <div className="w-full max-w-sm">
        <h1 className="text-2xl font-semibold tracking-tight">{isLogin ? "Sign in" : "Create your account"}</h1>
        <form onSubmit={submit} className="mt-8 space-y-4">
          {!isLogin && (
            <div>
              <label className="label" htmlFor="name">
                Name
              </label>
              <input id="name" name="name" className="field" required maxLength={120} autoComplete="name" />
            </div>
          )}
          <div>
            <label className="label" htmlFor="email">
              Email
            </label>
            <input id="email" name="email" type="email" className="field" required autoComplete="email" />
          </div>
          <div>
            <label className="label" htmlFor="password">
              Password
            </label>
            <input
              id="password"
              name="password"
              type="password"
              className="field"
              required
              minLength={isLogin ? undefined : 10}
              maxLength={200}
              autoComplete={isLogin ? "current-password" : "new-password"}
              aria-describedby={isLogin ? undefined : "pw-help"}
            />
            {!isLogin && (
              <p id="pw-help" className="mt-1.5 text-xs text-graphite">
                At least 10 characters.
              </p>
            )}
          </div>
          {error && (
            <p role="alert" className="rounded-md bg-bad/10 px-3 py-2 text-sm text-bad">
              {error}
            </p>
          )}
          <button className="btn-primary h-10 w-full" disabled={busy}>
            {busy && <Spinner />}
            {isLogin ? "Sign in" : "Create account"}
          </button>
        </form>
        <p className="mt-6 text-center text-sm text-graphite">
          {isLogin ? "New to Recall? " : "Already have an account? "}
          <Link to={isLogin ? "/signup" : "/login"} className="font-medium text-ink underline-offset-2 hover:underline">
            {isLogin ? "Create an account" : "Sign in"}
          </Link>
        </p>
      </div>
    </div>
  );
}
