import { useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, CircleDashed, FileSearch, Loader2, Moon, Quote, Sun, XCircle } from "lucide-react";
import type { Doc, Grounding } from "../lib/api";

export function Logo({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 font-semibold tracking-tight text-[17px] ${className}`}>
      <svg viewBox="0 0 32 32" className="h-6 w-6" aria-hidden>
        <rect width="32" height="32" rx="7" className="fill-ink" />
        <rect x="7" y="17" width="18" height="6" rx="1.5" fill="#FFE45C" />
        <path d="M10 9h8.5a4.5 4.5 0 0 1 0 9H10z M10 9v15" className="stroke-paper" strokeWidth="2.6" fill="none" strokeLinejoin="round" />
      </svg>
      Recall
    </span>
  );
}

export const Spinner = ({ className = "h-4 w-4" }: { className?: string }) => (
  <Loader2 className={`animate-spin ${className}`} aria-hidden />
);

export function PageLoader() {
  return (
    <div className="flex h-[60vh] items-center justify-center text-graphite" role="status">
      <Spinner className="h-5 w-5" />
      <span className="sr-only">Loading</span>
    </div>
  );
}

export function Skeleton({ className = "" }: { className?: string }) {
  return <div className={`animate-pulse rounded bg-ink/[0.06] ${className}`} />;
}

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="mx-auto max-w-sm py-16 text-center">
      <h2 className="font-semibold">{title}</h2>
      {children && <div className="mt-1.5 text-sm text-graphite">{children}</div>}
      {action && <div className="mt-5 flex justify-center gap-2">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, retry }: { error: unknown; retry?: () => void }) {
  return (
    <div className="mx-auto max-w-md py-16 text-center" role="alert">
      <AlertTriangle className="mx-auto mb-3 h-6 w-6 text-bad" aria-hidden />
      <p className="font-medium">{(error as Error)?.message ?? "Something went wrong."}</p>
      {retry && (
        <button className="btn-quiet mt-4" onClick={retry}>
          Try again
        </button>
      )}
    </div>
  );
}

const GROUNDING: Record<string, { label: string; tone: string; icon: ReactNode; help: string }> = {
  grounded: {
    label: "Fully cited",
    tone: "text-ok",
    icon: <CheckCircle2 className="h-3.5 w-3.5" />,
    help: "Every claim in this answer cites a passage from your documents.",
  },
  partial: {
    label: "Partly cited",
    tone: "text-warn",
    icon: <CircleDashed className="h-3.5 w-3.5" />,
    help: "Some sentences have no citation. Check those against the sources before relying on them.",
  },
  unverified: {
    label: "Not cited",
    tone: "text-bad",
    icon: <XCircle className="h-3.5 w-3.5" />,
    help: "This answer doesn't cite your documents. Treat it as unverified.",
  },
  not_found: {
    label: "Not in your documents",
    tone: "text-graphite",
    icon: <FileSearch className="h-3.5 w-3.5" />,
    help: "Recall couldn't find this in your library, so it didn't guess.",
  },
  extractive: {
    label: "Quoted passages",
    tone: "text-graphite",
    icon: <Quote className="h-3.5 w-3.5" />,
    help: "AI synthesis is off, so these are the closest passages, quoted verbatim.",
  },
};

export function GroundingBadge({ grounding }: { grounding: Grounding | null }) {
  if (!grounding) return null;
  const g = GROUNDING[grounding.level] ?? GROUNDING.unverified;
  const pct = grounding.level === "partial" && grounding.coverage != null ? ` (${Math.round(grounding.coverage * 100)}%)` : "";
  return (
    <span title={g.help} className={`inline-flex cursor-help items-center gap-1 text-xs font-medium ${g.tone}`}>
      {g.icon}
      {g.label}
      {pct}
    </span>
  );
}

const DOC_STATUS: Record<Doc["status"], { label: string; tone: string } | null> = {
  queued: { label: "Queued", tone: "text-graphite" },
  processing: { label: "Processing", tone: "text-graphite" },
  ready: null, // the normal state needs no label
  failed: { label: "Failed", tone: "text-bad" },
};

export function DocStatus({ status }: { status: Doc["status"] }) {
  const s = DOC_STATUS[status];
  if (!s) return null;
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 text-xs font-medium ${s.tone}`}>
      {(status === "queued" || status === "processing") && <Spinner className="h-3 w-3" />}
      {s.label}
    </span>
  );
}

/** Native <dialog>: focus trap, Escape and backdrop for free. */
export function Dialog({
  open,
  onClose,
  title,
  children,
  wide,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      className={`w-[calc(100%-2rem)] ${wide ? "max-w-2xl" : "max-w-md"} rounded-xl border border-rule bg-surface p-0 text-ink shadow-2xl`}
    >
      {open && (
        <div className="p-6">
          <h2 className="mb-3 text-lg font-semibold">{title}</h2>
          {children}
        </div>
      )}
    </dialog>
  );
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  body,
  confirmLabel,
  busy,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  busy?: boolean;
}) {
  return (
    <Dialog open={open} onClose={onClose} title={title}>
      <div className="text-graphite">{body}</div>
      <div className="mt-6 flex justify-end gap-2">
        <button className="btn-quiet" onClick={onClose}>
          Cancel
        </button>
        <button className="btn-danger" onClick={onConfirm} disabled={busy}>
          {busy && <Spinner />}
          {confirmLabel}
        </button>
      </div>
    </Dialog>
  );
}

export function ThemeToggle() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  const toggle = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle("dark", next);
    try {
      localStorage.theme = next ? "dark" : "light";
    } catch {
      /* storage blocked: theme still applies for this visit */
    }
  };
  return (
    <button className="btn-ghost h-8 w-8 px-0" onClick={toggle} aria-label={dark ? "Use light theme" : "Use dark theme"}>
      {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
    </button>
  );
}
