import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, Check, Copy, Filter, MessageSquarePlus, Square, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api, ask, type Doc, type Message, type Source, type ThreadDetail } from "../lib/api";
import { useMe, useMeta } from "../lib/auth";
import { Markdown } from "../lib/markdown";
import { SourcePanel } from "../components/SourcePanel";
import { ConfirmDialog, Dialog, EmptyState, ErrorState, GroundingBadge, Skeleton, Spinner } from "../components/ui";

const DEMO_PROMPTS = [
  "Does Cloudline's breach notification window meet our security policy?",
  "When do we have to decide on renewing Cloudline, and what happens if we miss it?",
  "Compare the liability caps in the Cloudline and Freightway agreements.",
  "What were the biggest risks flagged in the Q3 operating review?",
];

type Pending = { question: string; sources: Source[]; text: string };

const modelLabel = (m?: string | null) =>
  m ? m.replace(/^claude-/, "Claude ").replace(/-(\d+)-(\d+)$/, " $1.$2").replace(/(^|\s)([a-z])/g, (_, s, c) => s + c.toUpperCase()) : null;

export function Ask() {
  const { threadId } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: user } = useMe();
  const { data: meta } = useMeta();

  const docs = useQuery({ queryKey: ["documents"], queryFn: () => api.documents() });
  const threads = useQuery({ queryKey: ["threads"], queryFn: api.threads });
  const thread = useQuery({ queryKey: ["thread", threadId], queryFn: () => api.thread(threadId!), enabled: !!threadId });

  const [pending, setPending] = useState<Pending | null>(null);
  const [draft, setDraft] = useState("");
  const [scope, setScope] = useState<string[]>([]); // for a new thread, before it exists
  const [scopeOpen, setScopeOpen] = useState(false);
  const [panel, setPanel] = useState<{ sources: Source[]; n: number } | null>(null);
  const [toDelete, setToDelete] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [params, setParams] = useSearchParams();
  const streamThread = useRef<string | null>(null); // thread the in-flight answer belongs to
  const bottomRef = useRef<HTMLDivElement>(null);

  const readyDocs = useMemo(() => (docs.data?.items ?? []).filter((d) => d.status === "ready"), [docs.data]);
  const processing = (docs.data?.items ?? []).some((d) => d.status === "queued" || d.status === "processing");
  const activeScope = threadId ? (thread.data?.document_ids ?? []) : scope;
  const messages = thread.data?.messages ?? [];

  useEffect(() => {
    setPanel(null);
    // Navigating away mid-answer stops it; navigating to the thread we just created keeps it.
    if (streamThread.current && streamThread.current !== threadId) {
      abortRef.current?.abort();
      setPending(null);
    }
  }, [threadId]);

  // Deep links from a document page: /app/ask?doc=<id>&q=<question> prefill a scoped question.
  useEffect(() => {
    const q = params.get("q");
    const doc = params.get("doc");
    if (!q && !doc) return;
    if (q) setDraft(q);
    if (doc) setScope([doc]);
    setParams({}, { replace: true });
  }, [params, setParams]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [messages.length, pending?.text, pending?.sources.length]);

  // While documents are still processing, keep the library fresh so the composer unlocks on its own.
  useEffect(() => {
    if (!processing) return;
    const t = setInterval(() => qc.invalidateQueries({ queryKey: ["documents"] }), 2500);
    return () => clearInterval(t);
  }, [processing, qc]);

  const send = async (question: string) => {
    question = question.trim();
    if (!question || pending) return;
    let id = threadId;
    try {
      if (!id) {
        const t = await api.createThread(scope);
        id = t.id;
        qc.setQueryData(["thread", id], t);
        streamThread.current = id;
        navigate(`/app/ask/${id}`);
      }
    } catch (e) {
      toast.error((e as Error).message);
      return;
    }
    setDraft("");
    setPending({ question, sources: [], text: "" });
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    streamThread.current = id!;
    let asked: Message | null = null;
    try {
      await ask(
        id!,
        question,
        (e) => {
          if (e.event === "question") asked = e.data;
          else if (e.event === "sources") setPending((p) => p && { ...p, sources: e.data });
          else if (e.event === "delta") setPending((p) => p && { ...p, text: p.text + e.data.text });
          else if (e.event === "done") {
            qc.setQueryData<ThreadDetail>(["thread", id], (t) =>
              t ? { ...t, title: t.messages.length ? t.title : question.slice(0, 80), messages: [...t.messages, ...(asked ? [asked] : []), e.data] } : t,
            );
            setPending(null);
          } else if (e.event === "error") {
            toast.error(e.data.message);
            setDraft(question);
            setPending(null);
          }
        },
        ctrl.signal,
      );
    } catch (e) {
      toast.error((e as Error).message);
      setDraft(question);
      setPending(null);
    } finally {
      abortRef.current = null;
      streamThread.current = null;
      qc.invalidateQueries({ queryKey: ["threads"] });
      if (ctrl.signal.aborted) {
        setPending(null);
        qc.invalidateQueries({ queryKey: ["thread", id] });
      }
    }
  };

  const saveScope = async (ids: string[]) => {
    setScopeOpen(false);
    if (!threadId) return setScope(ids);
    try {
      await api.updateThread(threadId, { document_ids: ids });
      qc.invalidateQueries({ queryKey: ["thread", threadId] });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const deleteThread = async () => {
    const id = toDelete!;
    setToDelete(null);
    try {
      await api.deleteThread(id);
      qc.invalidateQueries({ queryKey: ["threads"] });
      if (id === threadId) navigate("/app/ask");
      toast.success("Conversation deleted");
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const noDocs = docs.isSuccess && docs.data.total === 0;
  const canAsk = readyDocs.length > 0;

  return (
    <div className="flex h-full">
      {/* conversation list */}
      <div className={`hidden w-64 shrink-0 flex-col border-r border-rule ${threads.data?.length || threadId ? "md:flex" : ""}`}>
        <div className="p-3">
          <Link to="/app/ask" className="btn-quiet w-full justify-start">
            <MessageSquarePlus className="h-4 w-4" />
            New question
          </Link>
        </div>
        <div className="flex-1 overflow-y-auto px-2 pb-3">
          {threads.isLoading && <div className="space-y-2 p-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-8" />)}</div>}
          {threads.data?.map((t) => (
            <div key={t.id} className="group relative">
              <Link
                to={`/app/ask/${t.id}`}
                className={`block truncate rounded-md py-2 pl-3 pr-8 text-sm ${t.id === threadId ? "bg-ink/[0.07] font-medium" : "text-graphite hover:bg-ink/[0.04] hover:text-ink"}`}
              >
                {t.title}
              </Link>
              <button
                className="absolute right-1 top-1/2 hidden -translate-y-1/2 rounded p-1.5 text-graphite hover:bg-ink/5 hover:text-bad focus:block group-hover:block"
                onClick={() => setToDelete(t.id)}
                aria-label={`Delete conversation ${t.title}`}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* conversation */}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex-1 overflow-y-auto">
          <div className="mx-auto max-w-[44rem] px-5 pb-8 pt-8">
            {threadId && thread.isError && <ErrorState error={thread.error} retry={() => thread.refetch()} />}
            {threadId && thread.isLoading && <Skeleton className="h-24" />}
            {noDocs && (
              <EmptyState
                title="No documents yet"
                action={
                  <Link to="/app/library" className="btn-primary">
                    Upload documents
                  </Link>
                }
              >
                Recall answers from your own PDFs, Word, Markdown and text files.
              </EmptyState>
            )}
            {!threadId && !noDocs && !pending && (
              <Welcome
                demo={!!user?.is_demo}
                docs={readyDocs}
                processing={processing}
                aiEnabled={meta?.ai_enabled ?? true}
                onPick={send}
              />
            )}
            <div className="space-y-10">
              {messages.map((m) =>
                m.role === "user" ? (
                  <Question key={m.id} text={m.content} />
                ) : (
                  <Answer
                    key={m.id}
                    message={m}
                    activeN={panel?.sources === m.sources ? panel.n : null}
                    onCite={(n) => setPanel({ sources: m.sources, n })}
                  />
                ),
              )}
              {pending && (
                <>
                  <Question text={pending.question} />
                  <div>
                    <div className="mb-2 flex items-center gap-2 text-sm text-graphite">
                      <Spinner className="h-3.5 w-3.5" />
                      {pending.sources.length === 0
                        ? "Searching your documents"
                        : pending.text
                          ? "Writing"
                          : `Reading ${pending.sources.length} passages`}
                    </div>
                    {pending.text && <Markdown text={pending.text} onCite={(n) => setPanel({ sources: pending.sources, n })} />}
                  </div>
                </>
              )}
            </div>
            <div ref={bottomRef} />
          </div>
        </div>

        {/* composer */}
        {!noDocs && (
          <div className="shrink-0 px-4 pb-4">
            <form
              className="mx-auto max-w-[44rem] rounded-xl border border-rule bg-surface shadow-sm focus-within:border-ink/30"
              onSubmit={(e: FormEvent) => {
                e.preventDefault();
                send(draft);
              }}
            >
              <label htmlFor="question" className="sr-only">
                Ask a question
              </label>
              <textarea
                id="question"
                rows={1}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e: KeyboardEvent<HTMLTextAreaElement>) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    send(draft);
                  }
                }}
                maxLength={4000}
                disabled={!canAsk}
                placeholder={canAsk ? "Ask about your documents" : "Waiting for documents to finish indexing"}
                className="block max-h-48 min-h-[52px] w-full resize-none bg-transparent px-4 pt-3.5 text-[15px] placeholder:text-graphite/70 focus:outline-none [field-sizing:content]"
              />
              <div className="flex items-center justify-between gap-2 px-2.5 pb-2.5">
                <button type="button" className="btn-ghost h-8 px-2 text-[13px]" onClick={() => setScopeOpen(true)} disabled={!canAsk}>
                  <Filter className="h-3.5 w-3.5" />
                  {activeScope.length ? `${activeScope.length} of ${readyDocs.length} documents` : "All documents"}
                </button>
                {pending ? (
                  <button type="button" className="btn-quiet h-8 w-8 px-0" onClick={() => abortRef.current?.abort()} aria-label="Stop">
                    <Square className="h-3.5 w-3.5 fill-current" />
                  </button>
                ) : (
                  <button className="btn-primary h-8 w-8 px-0" disabled={!draft.trim() || !canAsk} aria-label="Send question">
                    <ArrowUp className="h-4 w-4" />
                  </button>
                )}
              </div>
            </form>
          </div>
        )}
      </div>

      {panel && (
        <SourcePanel
          sources={panel.sources}
          active={panel.n}
          onSelect={(n) => setPanel({ ...panel, n })}
          onClose={() => setPanel(null)}
        />
      )}

      <ScopeDialog open={scopeOpen} docs={readyDocs} selected={activeScope} onClose={() => setScopeOpen(false)} onSave={saveScope} />
      <ConfirmDialog
        open={!!toDelete}
        onClose={() => setToDelete(null)}
        onConfirm={deleteThread}
        title="Delete this conversation?"
        body="This can't be undone."
        confirmLabel="Delete"
      />
    </div>
  );
}

function Question({ text }: { text: string }) {
  return <h2 className="whitespace-pre-wrap text-[17px] font-semibold leading-snug tracking-tight">{text}</h2>;
}

function Answer({ message, activeN, onCite }: { message: Message; activeN: number | null; onCite: (n: number) => void }) {
  const [copied, setCopied] = useState(false);
  const valid = useMemo(() => new Set(message.sources.map((s) => s.n)), [message.sources]);
  const cited = message.grounding?.cited ?? [];
  const copy = async () => {
    await navigator.clipboard.writeText(message.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div>
      <Markdown text={message.content} onCite={onCite} valid={valid} />
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-graphite">
        <GroundingBadge grounding={message.grounding} />
        {message.sources.length > 0 && (
          <button className="underline-offset-2 hover:text-ink hover:underline" onClick={() => onCite(activeN ?? cited[0] ?? message.sources[0].n)}>
            {message.sources.length} sources
          </button>
        )}
        {modelLabel(message.grounding?.model) && <span>{modelLabel(message.grounding?.model)}</span>}
        <button className="ml-auto inline-flex items-center gap-1 hover:text-ink" onClick={copy} aria-label="Copy answer">
          {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}

function Welcome({
  demo,
  docs,
  processing,
  aiEnabled,
  onPick,
}: {
  demo: boolean;
  docs: Doc[];
  processing: boolean;
  aiEnabled: boolean;
  onPick: (q: string) => void;
}) {
  // Suggested questions come from each document's AI insights when available.
  const details = useQueries({
    queries: (demo ? [] : docs.filter((d) => d.insights_status === "done").slice(0, 3)).map((d) => ({
      queryKey: ["document", d.id],
      queryFn: () => api.document(d.id),
      staleTime: 60_000,
    })),
  });
  const fromInsights = details.flatMap((q) => q.data?.insights?.suggested_questions?.slice(0, 2) ?? []).slice(0, 4);
  const prompts = demo ? DEMO_PROMPTS : fromInsights;

  return (
    <div className="pb-10 pt-[8vh]">
      <h1 className="text-2xl font-semibold tracking-tight">What do you want to know?</h1>
      {processing && docs.length === 0 && (
        <p className="mt-3 inline-flex items-center gap-2 text-sm text-graphite">
          <Spinner className="h-3.5 w-3.5" /> Indexing your documents
        </p>
      )}
      {!aiEnabled && <p className="mt-2 max-w-lg text-sm text-graphite">AI answers are off on this server. You'll get the most relevant passages, quoted.</p>}
      {prompts.length > 0 && docs.length > 0 && (
        <ul className="mt-6 divide-y divide-rule border-y border-rule">
          {prompts.map((p) => (
            <li key={p}>
              <button onClick={() => onPick(p)} className="w-full py-3 text-left text-[15px] leading-snug text-ink/80 transition-colors hover:text-ink">
                {p}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ScopeDialog({
  open,
  docs,
  selected,
  onClose,
  onSave,
}: {
  open: boolean;
  docs: Doc[];
  selected: string[];
  onClose: () => void;
  onSave: (ids: string[]) => void;
}) {
  const [picked, setPicked] = useState<string[]>(selected);
  useEffect(() => {
    if (open) setPicked(selected);
  }, [open, selected]);
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  return (
    <Dialog open={open} onClose={onClose} title="Search in">
      <ul className="max-h-72 space-y-1 overflow-y-auto">
        {docs.map((d) => (
          <li key={d.id}>
            <label className="flex cursor-pointer items-center gap-3 rounded-md px-2 py-2 hover:bg-ink/[0.04]">
              <input type="checkbox" className="h-4 w-4 accent-[rgb(var(--ink))]" checked={picked.includes(d.id)} onChange={() => toggle(d.id)} />
              <span className="truncate text-sm">{d.title}</span>
            </label>
          </li>
        ))}
      </ul>
      <div className="mt-6 flex justify-between gap-2">
        <button className="btn-ghost" onClick={() => setPicked([])}>
          Clear
        </button>
        <div className="flex gap-2">
          <button className="btn-quiet" onClick={onClose}>
            Cancel
          </button>
          <button className="btn-primary" onClick={() => onSave(picked)}>
            {picked.length ? `Search ${picked.length} ${picked.length === 1 ? "document" : "documents"}` : "Search all documents"}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
