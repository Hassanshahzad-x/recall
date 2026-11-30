import { useRef, useState, type DragEvent } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Search, Upload } from "lucide-react";
import { toast } from "sonner";
import { api, formatBytes, timeAgo, uploadFiles, type Doc } from "../lib/api";
import { useMeta } from "../lib/auth";
import { DocStatus, ErrorState, Skeleton } from "../components/ui";

export const ACCEPT = [".pdf", ".docx", ".txt", ".md", ".markdown"];

/** Client-side pre-check so obvious mistakes fail instantly. The server re-validates everything. */
export function validateFiles(files: File[], maxMb: number) {
  const ok: File[] = [];
  const rejected: { name: string; reason: string }[] = [];
  for (const f of files) {
    const ext = f.name.slice(f.name.lastIndexOf(".")).toLowerCase();
    if (!ACCEPT.includes(ext)) rejected.push({ name: f.name, reason: "Unsupported file type" });
    else if (f.size === 0) rejected.push({ name: f.name, reason: "File is empty" });
    else if (f.size > maxMb * 1024 * 1024) rejected.push({ name: f.name, reason: `Larger than ${maxMb} MB` });
    else ok.push(f);
  }
  return { ok, rejected };
}

const TYPE_LABEL: Record<string, string> = {
  "application/pdf": "PDF",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "Word",
  "text/markdown": "Markdown",
  "text/plain": "Text",
};

export function Library() {
  const qc = useQueryClient();
  const { data: meta } = useMeta();
  const [filter, setFilter] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const docs = useQuery({
    queryKey: ["documents"],
    queryFn: () => api.documents(),
    // Poll only while something is still being processed.
    refetchInterval: (q) =>
      q.state.data?.items.some((d) => d.status === "queued" || d.status === "processing" || (d.status === "ready" && d.insights_status === "pending"))
        ? 2000
        : false,
  });

  const upload = async (files: File[]) => {
    const maxMb = meta?.max_upload_mb ?? 20;
    const { ok, rejected } = validateFiles(files, maxMb);
    rejected.forEach((r) => toast.error(`${r.name}: ${r.reason}`));
    if (!ok.length) return;
    setProgress(0);
    try {
      const res = await uploadFiles(ok, setProgress);
      if (res.uploaded.length) toast.success(`Uploaded ${res.uploaded.length} ${res.uploaded.length === 1 ? "document" : "documents"}. Processing now.`);
      res.duplicates.forEach((d) => toast.info(`${d.filename} is already in your library`));
      res.rejected.forEach((r) => toast.error(`${r.filename}: ${r.reason}`));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setProgress(null);
      qc.invalidateQueries({ queryKey: ["documents"] });
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    upload([...e.dataTransfer.files]);
  };

  const items = (docs.data?.items ?? []).filter((d) => !filter || d.title.toLowerCase().includes(filter.toLowerCase()));

  const maxMb = meta?.max_upload_mb ?? 20;
  const choose = () => inputRef.current?.click();

  return (
    <div
      className={`mx-auto min-h-full max-w-4xl px-5 py-8 ${dragging ? "rounded-xl outline-dashed outline-2 -outline-offset-8 outline-ink/30" : ""}`}
      onDragOver={(e) => (e.preventDefault(), setDragging(true))}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDragging(false)}
      onDrop={onDrop}
    >
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Library</h1>
        <button className="btn-primary" onClick={choose} disabled={progress !== null} title={`PDF, Word, Markdown or text, up to ${maxMb} MB`}>
          <Upload className="h-4 w-4" />
          Upload
        </button>
      </div>

      <input
        ref={inputRef}
        type="file"
        multiple
        accept={ACCEPT.join(",")}
        className="hidden"
        onChange={(e) => {
          upload([...(e.target.files ?? [])]);
          e.target.value = "";
        }}
      />

      {progress !== null && (
        <div className="mt-6" role="progressbar" aria-valuenow={Math.round(progress * 100)} aria-valuemin={0} aria-valuemax={100} aria-label="Upload progress">
          <div className="mb-1.5 text-sm text-graphite">{progress < 1 ? `Uploading ${Math.round(progress * 100)}%` : "Checking files"}</div>
          <div className="h-1 overflow-hidden rounded-full bg-ink/10">
            <div className="h-full rounded-full bg-ink transition-[width]" style={{ width: `${progress * 100}%` }} />
          </div>
        </div>
      )}

      {docs.isError && <ErrorState error={docs.error} retry={() => docs.refetch()} />}
      {docs.isLoading && (
        <div className="mt-6 space-y-2">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-14" />
          ))}
        </div>
      )}
      {docs.isSuccess && docs.data.total === 0 && progress === null && (
        <button
          type="button"
          onClick={choose}
          className="mt-6 flex w-full flex-col items-center rounded-xl border-2 border-dashed border-rule px-6 py-16 text-center transition-colors hover:border-ink/25"
        >
          <span className="font-medium">Drop files here or click to upload</span>
          <span className="mt-1 text-sm text-graphite">PDF, Word, Markdown or text, up to {maxMb} MB each</span>
        </button>
      )}

      {docs.isSuccess && docs.data.total > 0 && (
        <>
          {docs.data.total > 8 && (
            <div className="relative mt-6">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-graphite" />
              <input className="field pl-9" placeholder="Filter" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter documents by title" />
            </div>
          )}
          <ul className="mt-6 divide-y divide-rule border-y border-rule">
            {items.map((d) => (
              <DocRow key={d.id} doc={d} />
            ))}
            {items.length === 0 && <li className="py-6 text-center text-sm text-graphite">No documents match “{filter}”.</li>}
          </ul>
        </>
      )}
    </div>
  );
}

function DocRow({ doc }: { doc: Doc }) {
  const facts = [TYPE_LABEL[doc.mime] ?? "File", doc.page_count ? `${doc.page_count} pages` : null, formatBytes(doc.size_bytes), timeAgo(doc.created_at)]
    .filter(Boolean)
    .join(", ");
  return (
    <li>
      <Link to={`/app/library/${doc.id}`} className="-mx-3 flex items-center gap-4 rounded-md px-3 py-3 transition-colors hover:bg-ink/[0.03]">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate font-medium">{doc.title}</span>
            {doc.doc_type && doc.doc_type !== "other" && (
              <span className="text-xs capitalize text-graphite">{doc.doc_type}</span>
            )}
          </div>
          {doc.status === "failed" ? (
            <p className="mt-0.5 text-sm text-bad">{doc.error}</p>
          ) : doc.summary ? (
            <p className="mt-0.5 line-clamp-1 text-sm text-graphite">{doc.summary}</p>
          ) : (
            <p className="mt-0.5 text-sm text-graphite">{facts}</p>
          )}
        </div>
        <DocStatus status={doc.status} />
      </Link>
    </li>
  );
}
