import { useState } from "react";
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate } from "react-router-dom";
import { BookOpen, FileText, LogOut, Menu, MessageSquareText, Settings, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { useMe, useMeta, useSetSession } from "../lib/auth";
import { Logo, PageLoader, ThemeToggle } from "./ui";

const NAV = [
  { to: "/app/ask", label: "Ask", icon: MessageSquareText },
  { to: "/app/library", label: "Library", icon: FileText },
  { to: "/app/briefs", label: "Briefs", icon: BookOpen },
  { to: "/app/settings", label: "Settings", icon: Settings },
];

export function AppShell() {
  const { data: user, isLoading } = useMe();
  const { data: meta } = useMeta();
  const setSession = useSetSession();
  const navigate = useNavigate();
  const location = useLocation();
  const [open, setOpen] = useState(false);

  if (isLoading) return <PageLoader />;
  if (!user) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname)}`} replace />;

  const signOut = async (to = "/") => {
    try {
      await api.logout();
    } finally {
      setSession(null);
      navigate(to);
      if (to === "/") toast.success("Signed out");
    }
  };

  const sidebar = (
    <nav className="flex h-full flex-col gap-1 p-3" aria-label="Main">
      <div className="mb-5 flex h-10 items-center justify-between px-2">
        <Link to="/app/ask" onClick={() => setOpen(false)}>
          <Logo />
        </Link>
        <button className="btn-ghost h-8 w-8 px-0 lg:hidden" onClick={() => setOpen(false)} aria-label="Close menu">
          <X className="h-4 w-4" />
        </button>
      </div>
      {NAV.map(({ to, label, icon: Icon }) => (
        <NavLink
          key={to}
          to={to}
          onClick={() => setOpen(false)}
          className={({ isActive }) =>
            `flex h-9 items-center gap-2.5 rounded-md px-2.5 text-sm font-medium transition-colors ${
              isActive ? "bg-ink/[0.07] text-ink" : "text-graphite hover:bg-ink/[0.04] hover:text-ink"
            }`
          }
        >
          <Icon className="h-4 w-4" aria-hidden />
          {label}
        </NavLink>
      ))}
      <div className="mt-auto border-t border-rule pt-3">
        <div className="flex items-center gap-2 px-1">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-marker/60 text-sm font-semibold text-marker-ink">
            {user.name.slice(0, 1).toUpperCase()}
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium">{user.name}</div>
            {!user.is_demo && <div className="truncate text-xs text-graphite">{user.email}</div>}
          </div>
          <ThemeToggle />
          <button className="btn-ghost h-8 w-8 px-0" onClick={() => signOut()} aria-label="Sign out" title="Sign out">
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </nav>
  );

  return (
    <div className="flex h-dvh overflow-hidden">
      <aside className="hidden w-60 shrink-0 border-r border-rule bg-surface/60 lg:block">{sidebar}</aside>
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/40" onClick={() => setOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-72 bg-surface shadow-xl">{sidebar}</aside>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        {user.is_demo && (
          <div className="flex shrink-0 items-center justify-center gap-3 border-b border-marker/60 bg-marker/25 px-4 py-1.5 text-[13px]">
            <span>Sample workspace, deleted after {meta?.demo_ttl_hours ?? 24} hours</span>
            <button className="font-semibold underline underline-offset-2" onClick={() => signOut("/signup")}>
              Create account
            </button>
          </div>
        )}
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-rule px-3 lg:hidden">
          <button className="btn-ghost h-8 w-8 px-0" onClick={() => setOpen(true)} aria-label="Open menu">
            <Menu className="h-5 w-5" />
          </button>
          <Logo />
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
