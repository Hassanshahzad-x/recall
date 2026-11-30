import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, timeAgo, type BriefStatus } from "../lib/api";
import { useMe, useMeta } from "../lib/auth";
import { ErrorState, Skeleton, Spinner } from "../components/ui";

const DEMO_OBJECTIVES = [
  "Review our vendor agreements for breach notification and liability terms, and flag anything that conflicts with the security policy.",
  "Prepare a briefing on the Cloudline renewal decision: deadlines, costs, service problems and exit options.",
];

export const BRIEF_STATUS: Record<BriefStatus, { label: string; tone: string }> = {
  planning: { label: "Drafting plan", tone: "text-graphite" },
  awaiting_approval: { label: "Needs your approval", tone: "rounded bg-marker px-1.5 py-0.5 text-marker-ink" },
  researching: { label: "Researching", tone: "text-graphite" },
  completed: { label: "Ready", tone: "text-ok" },
  failed: { label: "Stopped", tone: "text-bad" },
  cancelled: { label: "Cancelled", tone: "text-graphite" },
};

/** Without AI the title is the objective cut at 70 characters; show the whole objective instead. */
export const briefHeading = (b: { title: string; objective: string }) => (b.objective.startsWith(b.title) ? b.objective : b.title);

export function BriefStatusPill({ status }: { status: BriefStatus }) {
  const s = BRIEF_STATUS[status];
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs font-medium ${s.tone}`}>
      {(status === "planning" || status === "researching") && <Spinner className="h-3 w-3" />}
      {s.label}
    </span>
  );
}

export function Briefs() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: user } = useMe();
  const { data: meta } = useMeta();
  const [objective, setObjective] = useState("");
  const [scope, setScope] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const docs = useQuery({ queryKey: ["documents"], queryFn: () => api.documents() });
  const briefs = useQuery({
    queryKey: ["briefs"],
    queryFn: api.briefs,
    refetchInterval: (q) => (q.state.data?.some((b) => b.status === "planning" || b.status === "researching") ? 3000 : false),
  });
  const ready = (docs.data?.items ?? []).filter((d) => d.status === "ready");

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const b = await api.createBrief(objective.trim(), scope);
      qc.invalidateQueries({ queryKey: ["briefs"] });
      navigate(`/app/briefs/${b.id}`);
    } catch (err) {
      toast.error((err as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl px-5 py-8">
      <h1 className="text-2xl font-semibold tracking-tight">Briefs</h1>

      <form onSubmit={create} className="mt-6 rounded-xl border border-rule bg-surface p-5">
        <label htmlFor="objective" className="label">
          What should the brief cover?
        </label>
        <textarea
          id="objective"
          value={objective}
          onChange={(e) => setObjective(e.target.value)}
          rows={3}
          minLength={10}
          maxLength={2000}
          required
          placeholder="Compare termination and liability terms across our vendor contracts"
          className="field h-auto resize-y py-2.5 leading-6"
        />
        {user?.is_demo && !objective && (
          <div className="mt-2 flex flex-wrap gap-2">
            {DEMO_OBJECTIVES.map((o) => (
              <button type="button" key={o} onClick={() => setObjective(o)} className="rounded-md border border-rule px-2.5 py-1.5 text-left text-xs text-graphite hover:border-ink/25 hover:text-ink">
                {o}
              </button>
            ))}
          </div>
        )}
        {ready.length > 1 && (
          <fieldset className="mt-4">
            <legend className="text-sm font-medium">
              Documents <span className="font-normal text-graphite">(all if none selected)</span>
            </legend>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {ready.map((d) => {
                const on = scope.includes(d.id);
                return (
                  <button
                    type="button"
                    key={d.id}
                    aria-pressed={on}
                    onClick={() => setScope((s) => (on ? s.filter((x) => x !== d.id) : [...s, d.id]))}
                    className={`max-w-full truncate rounded-full border px-3 py-1 text-xs transition-colors ${on ? "border-ink bg-ink text-paper" : "border-rule text-graphite hover:border-ink/30"}`}
                  >
                    {d.title}
                  </button>
                );
              })}
            </div>
          </fieldset>
        )}
        <div className="mt-4 flex justify-end">
          <button className="btn-primary" disabled={busy || objective.trim().length < 10 || ready.length === 0}>
            {busy && <Spinner />}
            {meta?.ai_enabled ? "Draft a plan" : "Create brief"}
          </button>
        </div>
        {docs.isSuccess && ready.length === 0 && (
          <p className="mt-3 text-sm text-graphite">
            <Link to="/app/library" className="font-medium text-ink underline underline-offset-2">
              Upload a document
            </Link>{" "}
            first.
          </p>
        )}
      </form>

      <div className="mt-10">
        {briefs.isLoading && <Skeleton className="h-20" />}
        {briefs.isError && <ErrorState error={briefs.error} retry={() => briefs.refetch()} />}
        {!!briefs.data?.length && (
          <ul className="divide-y divide-rule border-y border-rule">
            {briefs.data.map((b) => (
              <li key={b.id}>
                <Link to={`/app/briefs/${b.id}`} className="-mx-3 flex items-center gap-4 rounded-md px-3 py-3 hover:bg-ink/[0.03]">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{briefHeading(b)}</div>
                    <div className="truncate text-sm text-graphite">
                      {b.status === "researching" ? `${b.progress.done} of ${b.progress.total} questions answered` : `Updated ${timeAgo(b.updated_at)}`}
                    </div>
                  </div>
                  <BriefStatusPill status={b.status} />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
