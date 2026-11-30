import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ExternalLink, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api, fileUrl, formatBytes, timeAgo } from "../lib/api";
import { useMeta } from "../lib/auth";
import { ConfirmDialog, DocStatus, ErrorState, PageLoader, Skeleton, Spinner } from "../components/ui";
import { plain, sourceLocation } from "../components/SourcePanel";

export function DocumentDetail() {
  const { docId } = useParams();
  const [params] = useSearchParams();
  const focusChunk = params.get("chunk");
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: meta } = useMeta();
  const [confirm, setConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const doc = useQuery({
    queryKey: ["document", docId],
    queryFn: () => api.document(docId!),
    refetchInterval: (q) => {
      const d = q.state.data;
      return d && (d.status === "queued" || d.status === "processing" || (d.status === "ready" && d.insights_status === "pending")) ? 2000 : false;
    },
  });
  const chunks = useQuery({ queryKey: ["chunks", docId], queryFn: () => api.chunks(docId!), enabled: doc.data?.status === "ready" });

  useEffect(() => {
    if (focusChunk && chunks.data) document.getElementById(`chunk-${focusChunk}`)?.scrollIntoView({ block: "center" });
  }, [focusChunk, chunks.data]);

  if (doc.isLoading) return <PageLoader />;
  if (doc.isError) return <ErrorState error={doc.error} retry={() => doc.refetch()} />;
  const d = doc.data!;
  const ins = d.insights;

  const remove = async () => {
    setDeleting(true);
    try {
      await api.deleteDocument(d.id);
      qc.invalidateQueries({ queryKey: ["documents"] });
      toast.success(`Deleted ${d.title}`);
      navigate("/app/library");
    } catch (e) {
      toast.error((e as Error).message);
      setDeleting(false);
    }
  };

  const regenerate = async () => {
    try {
      await api.regenerateInsights(d.id);
      qc.invalidateQueries({ queryKey: ["document", docId] });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const askUrl = (q: string) => `/app/ask?doc=${d.id}&q=${encodeURIComponent(q)}`;

  return (
    <div className="mx-auto max-w-4xl px-5 py-8">
      <Link to="/app/library" className="inline-flex items-center gap-1.5 text-sm text-graphite hover:text-ink">
        <ArrowLeft className="h-4 w-4" /> Library
      </Link>

      <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">{d.title}</h1>
          <p className="mt-1 text-sm text-graphite">
            {[d.filename.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ") === d.title ? null : d.filename, d.page_count ? `${d.page_count} pages` : null, `${d.chunk_count} passages`, formatBytes(d.size_bytes), `added ${timeAgo(d.created_at)}`]
              .filter(Boolean)
              .join(", ")}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <DocStatus status={d.status} />
          <a href={fileUrl(d.id)} target="_blank" rel="noreferrer" className="btn-quiet">
            <ExternalLink className="h-4 w-4" /> Original
          </a>
          <button className="btn-quiet h-9 w-9 px-0 text-bad" onClick={() => setConfirm(true)} aria-label="Delete document">
            <Trash2 className="h-4 w-4" />
          </button>
        </div>
      </div>

      {d.status === "failed" && <p className="mt-6 rounded-lg bg-bad/10 px-4 py-3 text-sm text-bad">{d.error}</p>}
      {(d.status === "queued" || d.status === "processing") && (
        <p className="mt-6 inline-flex items-center gap-2 text-sm text-graphite">
          <Spinner className="h-3.5 w-3.5" /> Extracting text and building the search index
        </p>
      )}

      {d.status === "ready" && d.insights_status !== "skipped" && (
        <section className="mt-8 rounded-xl border border-rule bg-surface p-6">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-semibold">Overview</h2>
            {meta?.ai_enabled && (d.insights_status === "done" || d.insights_status === "failed") && (
              <button className="btn-ghost h-8 text-[13px]" onClick={regenerate}>
                <RefreshCw className="h-3.5 w-3.5" /> Regenerate
              </button>
            )}
          </div>
          {d.insights_status === "pending" && (
            <div className="mt-4 space-y-2">
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-4/5" />
              <Skeleton className="h-4 w-3/5" />
            </div>
          )}
          {d.insights_status === "failed" && <p className="mt-3 text-sm text-bad">The overview couldn't be generated. Try regenerating it.</p>}
          {ins && d.insights_status === "done" && (
            <div className="mt-4 grid gap-8 md:grid-cols-[1.4fr_1fr]">
              <div>
                <p className="font-serif text-[17px] leading-relaxed">{ins.summary}</p>
                {ins.key_points.length > 0 && (
                  <ul className="mt-4 list-disc space-y-1.5 pl-5 text-[15px] marker:text-graphite">
                    {ins.key_points.map((p) => (
                      <li key={p}>{p}</li>
                    ))}
                  </ul>
                )}
                {ins.suggested_questions.length > 0 && (
                  <div className="mt-6">
                    <h3 className="text-sm font-semibold">Ask about this document</h3>
                    <ul className="mt-2 space-y-1.5">
                      {ins.suggested_questions.map((q) => (
                        <li key={q}>
                          <Link to={askUrl(q)} className="text-sm underline decoration-marker decoration-2 underline-offset-4 hover:decoration-ink">
                            {q}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
              <div className="space-y-6 text-sm">
                {ins.key_dates.length > 0 && (
                  <div>
                    <h3 className="font-semibold">Key dates</h3>
                    <dl className="mt-2 space-y-2">
                      {ins.key_dates.map((k) => (
                        <div key={k.date + k.description}>
                          <dt className="font-medium">{k.date}</dt>
                          <dd className="text-graphite">{k.description}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                )}
                {ins.entities.length > 0 && (
                  <div>
                    <h3 className="font-semibold">Mentioned</h3>
                    <ul className="mt-2 flex flex-wrap gap-1.5">
                      {ins.entities.map((e) => (
                        <li key={e.name} className="rounded-md bg-ink/5 px-2 py-1 text-xs" title={e.kind}>
                          {e.name}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <p className="text-xs text-graphite">AI-generated{ins.truncated ? " from the first part of the document" : ""}. Check details against the passages.</p>
              </div>
            </div>
          )}
        </section>
      )}

      {d.status === "ready" && (
        <section className="mt-10">
          <h2 className="font-semibold">Passages</h2>
          {chunks.isLoading && <Skeleton className="mt-4 h-32" />}
          <ol className="mt-3 divide-y divide-rule border-y border-rule">
            {chunks.data?.map((c) => (
              <li key={c.id} id={`chunk-${c.id}`} className={`scroll-mt-24 py-4 ${c.id === focusChunk ? "-mx-4 rounded-lg bg-marker/10 px-4" : ""}`}>
                <div className="mb-1 text-xs text-graphite">{sourceLocation(c) || `Passage ${c.ordinal + 1}`}</div>
                <p className="whitespace-pre-line font-serif text-[15px] leading-relaxed">
                  {c.id === focusChunk ? <span className="highlight">{plain(c.text)}</span> : plain(c.text)}
                </p>
              </li>
            ))}
          </ol>
        </section>
      )}

      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={remove}
        busy={deleting}
        title={`Delete ${d.title}?`}
        body="The file, its passages and its search index will be permanently deleted. Past answers that cited it keep their quoted text."
        confirmLabel="Delete document"
      />
    </div>
  );
}
