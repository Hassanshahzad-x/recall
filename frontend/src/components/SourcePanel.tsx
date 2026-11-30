import { useEffect, useRef } from "react";
import { Link } from "react-router-dom";
import { ExternalLink, X } from "lucide-react";
import { fileUrl, type Source } from "../lib/api";

/** Passages keep their markdown emphasis for the model; readers don't need the asterisks. */
export const plain = (text: string) => text.replace(/\*\*|__/g, "");

export function sourceLocation(s: Pick<Source, "page" | "heading">) {
  return [s.page ? `Page ${s.page}` : null, s.heading].filter(Boolean).join(", ");
}

/**
 * The evidence pane: every source behind an answer, with the active citation highlighted
 * like a marker on paper. On small screens it becomes a bottom sheet.
 */
export function SourcePanel({
  sources,
  active,
  onSelect,
  onClose,
  title = "Sources",
}: {
  sources: Source[];
  active: number | null;
  onSelect: (n: number) => void;
  onClose: () => void;
  title?: string;
}) {
  const refs = useRef<Record<number, HTMLLIElement | null>>({});
  useEffect(() => {
    if (active != null) refs.current[active]?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [active]);

  return (
    <aside
      aria-label={title}
      className="fixed inset-x-0 bottom-0 z-30 flex max-h-[70vh] flex-col rounded-t-2xl border-t border-rule bg-surface shadow-2xl lg:static lg:z-auto lg:max-h-none lg:w-[380px] lg:shrink-0 lg:rounded-none lg:border-l lg:border-t-0 lg:shadow-none xl:w-[420px]"
    >
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-rule px-4">
        <h2 className="text-sm font-semibold">
          {title} <span className="font-normal text-graphite">({sources.length})</span>
        </h2>
        <button className="btn-ghost h-8 w-8 px-0" onClick={onClose} aria-label="Close sources">
          <X className="h-4 w-4" />
        </button>
      </div>
      <ol className="flex-1 space-y-2 overflow-y-auto p-3">
        {sources.map((s) => {
          const isActive = s.n === active;
          return (
            <li
              key={s.n}
              ref={(el) => (refs.current[s.n] = el)}
              className={`rounded-lg border p-3 transition-colors ${isActive ? "border-marker bg-marker/10" : "border-transparent hover:bg-ink/[0.03]"}`}
            >
              <button className="w-full text-left" onClick={() => onSelect(s.n)} aria-pressed={isActive}>
                <div className="flex items-start gap-2">
                  <span className="cite pointer-events-none mt-0.5 shrink-0">{s.n}</span>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium">{s.document_title}</div>
                    {sourceLocation(s) && <div className="truncate text-xs text-graphite">{sourceLocation(s)}</div>}
                  </div>
                </div>
                <p className={`mt-2 font-serif text-[14.5px] leading-relaxed ${isActive ? "" : "line-clamp-3 text-ink/80"}`}>
                  {isActive ? <span className="highlight">{plain(s.text)}</span> : plain(s.text)}
                </p>
              </button>
              {isActive && (
                <div className="mt-3 flex flex-wrap gap-3 text-xs">
                  <Link to={`/app/library/${s.document_id}?chunk=${s.chunk_id}`} className="font-medium underline-offset-2 hover:underline">
                    View in document
                  </Link>
                  <a
                    href={fileUrl(s.document_id, s.page)}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-graphite underline-offset-2 hover:text-ink hover:underline"
                  >
                    {s.page ? `Open original at page ${s.page}` : "Open original"}
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </aside>
  );
}
