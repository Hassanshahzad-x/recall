import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Check, Circle, Download, Plus, RotateCcw, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { api, timeAgo, type BriefDetail as Brief, type Step } from "../lib/api";
import { Markdown } from "../lib/markdown";
import { SourcePanel } from "../components/SourcePanel";
import { ConfirmDialog, ErrorState, GroundingBadge, PageLoader, Spinner } from "../components/ui";
import { BriefStatusPill, briefHeading } from "./Briefs";

const ACTIVE = new Set(["planning", "researching"]);

export function BriefDetail() {
  const { briefId } = useParams();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [panel, setPanel] = useState<number | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const brief = useQuery({
    queryKey: ["brief", briefId],
    queryFn: () => api.brief(briefId!),
    refetchInterval: (q) => (q.state.data && ACTIVE.has(q.state.data.status) ? 1500 : false),
  });

  const act = async (fn: () => Promise<Brief>, done?: string) => {
    try {
      qc.setQueryData(["brief", briefId], await fn());
      qc.invalidateQueries({ queryKey: ["briefs"] });
      if (done) toast.success(done);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  if (brief.isLoading) return <PageLoader />;
  if (brief.isError) return <ErrorState error={brief.error} retry={() => brief.refetch()} />;
  const b = brief.data!;

  const remove = async () => {
    try {
      await api.deleteBrief(b.id);
      qc.invalidateQueries({ queryKey: ["briefs"] });
      navigate("/app/briefs");
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <div className="flex h-full">
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-[46rem] px-5 py-8">
          <div className="flex items-center gap-2">
            <Link to="/app/briefs" className="mr-auto inline-flex items-center gap-1.5 text-sm text-graphite hover:text-ink">
              <ArrowLeft className="h-4 w-4" /> Briefs
            </Link>
            {b.status === "completed" && (
              <a href={`/api/briefs/${b.id}/export.md`} className="btn-quiet" download>
                <Download className="h-4 w-4" /> Export Markdown
              </a>
            )}
            {(b.status === "failed" || b.status === "cancelled") && (
              <button className="btn-quiet" onClick={() => act(() => api.resumeBrief(b.id), "Resumed")}>
                <RotateCcw className="h-4 w-4" /> Resume
              </button>
            )}
            {ACTIVE.has(b.status) && (
              <button className="btn-quiet" onClick={() => act(() => api.cancelBrief(b.id))}>
                <X className="h-4 w-4" /> Stop
              </button>
            )}
            <button className="btn-quiet h-9 w-9 px-0 text-bad" onClick={() => setConfirmDelete(true)} aria-label="Delete brief" title="Delete brief">
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
          <h1 className="mt-4 text-2xl font-semibold tracking-tight">{briefHeading(b)}</h1>
          {briefHeading(b) === b.title && b.objective !== b.title && <p className="mt-2 text-graphite">{b.objective}</p>}
          {b.status !== "awaiting_approval" && b.status !== "completed" && (
            <div className="mt-3">
              <BriefStatusPill status={b.status} />
            </div>
          )}

          {b.error && <p className="mt-6 rounded-lg bg-bad/10 px-4 py-3 text-sm text-bad">{b.error} Resume to retry from the last finished question.</p>}

          {b.status === "planning" && (
            <p className="mt-10 flex items-center gap-2 text-graphite">
              <Spinner /> Reading your library and drafting research questions
            </p>
          )}

          {b.status === "awaiting_approval" && (
            <PlanEditor
              brief={b}
              onApprove={(steps) =>
                act(async () => {
                  await api.updatePlan(b.id, steps);
                  return api.approveBrief(b.id);
                })
              }
            />
          )}

          {(b.status === "researching" || ((b.status === "failed" || b.status === "cancelled") && b.steps.length > 0)) && (
            <Progress steps={b.steps} active={b.status === "researching"} />
          )}

          {b.status === "completed" && b.report && (
            <>
              <article className="mt-8 border-t border-rule pt-2">
                <Markdown text={b.report} onCite={setPanel} valid={new Set(b.sources.map((s) => s.n))} />
              </article>
              <section className="mt-12 border-t border-rule pt-6">
                <h2 className="font-semibold">Findings by question</h2>
                <div className="mt-4 space-y-2">
                  {b.steps.map((s, i) => (
                    <details key={s.id} className="group rounded-lg border border-rule bg-surface">
                      <summary className="flex cursor-pointer list-none items-start gap-3 px-4 py-3">
                        <span className="mt-px text-sm font-semibold text-graphite">{i + 1}</span>
                        <span className="flex-1 text-sm font-medium">{s.question}</span>
                        <GroundingBadge grounding={s.grounding} />
                      </summary>
                      <div className="border-t border-rule px-4 pb-4">
                        <Markdown text={s.finding ?? ""} onCite={setPanel} className="prose-answer text-[15.5px]" />
                      </div>
                    </details>
                  ))}
                </div>
              </section>
            </>
          )}

          <Timeline brief={b} />
        </div>
      </div>
      {panel != null && b.sources.length > 0 && (
        <SourcePanel sources={b.sources} active={panel} onSelect={setPanel} onClose={() => setPanel(null)} />
      )}
      <ConfirmDialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        onConfirm={remove}
        title="Delete this brief?"
        body="The plan, findings and report will be permanently deleted."
        confirmLabel="Delete"
      />
    </div>
  );
}

type DraftStep = { id?: string; question: string; rationale?: string };

function PlanEditor({ brief, onApprove }: { brief: Brief; onApprove: (steps: DraftStep[]) => Promise<void> }) {
  // An empty plan starts with one blank question so there's somewhere to type.
  const fromBrief = () => (brief.steps.length ? brief.steps.map(({ id, question, rationale }) => ({ id, question, rationale })) : [{ question: "" }]);
  const [steps, setSteps] = useState<DraftStep[]>(fromBrief);
  const [busy, setBusy] = useState(false);
  const note = useMemo(() => {
    const ev = brief.events.find((e) => e.kind === "plan_created");
    return (ev?.data?.note as string | undefined) || null;
  }, [brief.events]);
  useEffect(() => {
    setSteps(fromBrief());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset only when the server's steps change
  }, [brief.steps]);

  const valid = steps.filter((s) => s.question.trim().length >= 5);
  const update = (i: number, question: string) => setSteps((s) => s.map((x, j) => (j === i ? { ...x, question } : x)));

  return (
    <section className="mt-8 rounded-xl border-2 border-marker/70 bg-surface p-5">
      <h2 className="font-semibold">{brief.mode === "ai" ? "Review the research plan" : "Write the research plan"}</h2>
      <p className="mt-1 text-sm text-graphite">
        {brief.mode === "ai"
          ? "Edit, remove or add questions. Nothing runs until you approve."
          : "Add the questions to answer. Recall quotes the most relevant passages for each."}
      </p>
      {note && (
        <p className="mt-4 rounded-md bg-marker/20 px-3 py-2 text-sm">
          {note}
        </p>
      )}
      <ol className="mt-5 space-y-3">
        {steps.map((s, i) => (
          <li key={s.id ?? `new-${i}`} className="flex items-start gap-3">
            <span className="mt-2.5 w-5 shrink-0 text-right text-sm font-semibold text-graphite">{i + 1}</span>
            <div className="min-w-0 flex-1">
              <input
                className="field"
                value={s.question}
                maxLength={300}
                onChange={(e) => update(i, e.target.value)}
                aria-label={`Research question ${i + 1}`}
                placeholder="A specific question"
              />
              {s.rationale && <p className="mt-1 text-xs text-graphite">{s.rationale}</p>}
            </div>
            <button className="btn-ghost mt-0.5 h-9 w-9 px-0" onClick={() => setSteps((x) => x.filter((_, j) => j !== i))} aria-label={`Remove question ${i + 1}`}>
              <X className="h-4 w-4" />
            </button>
          </li>
        ))}
      </ol>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <button className="btn-ghost" onClick={() => setSteps((s) => [...s, { question: "" }])} disabled={steps.length >= 8}>
          <Plus className="h-4 w-4" /> Add question
        </button>
        <button
          className="btn-primary"
          disabled={busy || valid.length === 0}
          onClick={async () => {
            setBusy(true);
            await onApprove(valid);
            setBusy(false);
          }}
        >
          {busy && <Spinner />}
          Approve and start research
        </button>
      </div>
    </section>
  );
}

function Progress({ steps, active }: { steps: Step[]; active: boolean }) {
  const done = steps.filter((s) => s.status === "done").length;
  const current = active ? steps.findIndex((s) => s.status !== "done") : -1;
  return (
    <section className="mt-8">
      <div className="flex items-center justify-between text-sm">
        <span className="font-medium">
          {done} of {steps.length} questions answered
        </span>
        {active && done === steps.length && <span className="text-graphite">Writing the brief</span>}
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-ink/10">
        <div className="h-full rounded-full bg-ink transition-[width] duration-500" style={{ width: `${(done / Math.max(steps.length, 1)) * 100}%` }} />
      </div>
      <ol className="mt-5 space-y-2.5">
        {steps.map((s, i) => (
          <li key={s.id} className="flex items-start gap-3 text-sm">
            <span className="mt-0.5 shrink-0">
              {s.status === "done" ? (
                <Check className="h-4 w-4 text-ok" />
              ) : i === current ? (
                <Spinner className="h-4 w-4 text-warn" />
              ) : (
                <Circle className="h-4 w-4 text-rule" />
              )}
            </span>
            <span className={s.status === "done" ? "" : i === current ? "font-medium" : "text-graphite"}>{s.question}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function Timeline({ brief }: { brief: Brief }) {
  const [open, setOpen] = useState(false);
  const events = open ? brief.events : brief.events.slice(-4);
  return (
    <section className="mt-12 border-t border-rule pt-6">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">Activity</h2>
        {brief.events.length > 4 && (
          <button className="text-xs text-graphite hover:text-ink" onClick={() => setOpen(!open)}>
            {open ? "Show recent" : `Show all ${brief.events.length}`}
          </button>
        )}
      </div>
      <ol className="mt-4 space-y-2 border-l border-rule pl-4">
        {events.map((e) => (
          <li key={e.id} className="relative text-sm">
            <span className={`absolute -left-[21px] top-[7px] h-2 w-2 rounded-full ${e.kind === "failed" || e.kind === "retry" ? "bg-bad" : e.kind === "tool_call" ? "bg-marker" : "bg-graphite/50"}`} />
            <span className={e.kind === "tool_call" ? "text-graphite" : ""}>{e.message}</span>
            {e.kind === "tool_call" && typeof e.data?.results === "number" && <span className="text-graphite"> ({e.data.results} passages)</span>}
            <span className="ml-2 text-xs text-graphite/80">{timeAgo(e.created_at)}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
