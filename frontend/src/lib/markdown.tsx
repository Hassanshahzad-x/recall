// A deliberately small markdown renderer: headings, lists, paragraphs, bold/italic/code, and [n]
// citation chips. Builds React elements (never innerHTML), so model output can't inject markup.
import type { ReactNode } from "react";

type Block =
  | { type: "h"; level: 2 | 3; text: string }
  | { type: "ul" | "ol"; items: string[] }
  | { type: "p"; text: string };

export function parseBlocks(src: string): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  let list: { type: "ul" | "ol"; items: string[] } | null = null;
  const flush = () => {
    if (para.length) blocks.push({ type: "p", text: para.join(" ") });
    if (list) blocks.push(list);
    para = [];
    list = null;
  };
  for (const raw of src.split("\n")) {
    const line = raw.trimEnd();
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    const ul = /^\s*[-*•]\s+(.*)$/.exec(line);
    const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (!line.trim()) flush();
    else if (h) {
      flush();
      blocks.push({ type: "h", level: h[1].length <= 2 ? 2 : 3, text: h[2] });
    } else if (ul || ol) {
      const type = ul ? "ul" : "ol";
      if (para.length || (list && list.type !== type)) flush();
      list ??= { type, items: [] };
      list.items.push((ul ?? ol)![1]);
    } else if (list && /^\s{2,}/.test(raw)) {
      list.items[list.items.length - 1] += " " + line.trim(); // continuation of a list item
    } else {
      if (list) flush();
      para.push(line.trim());
    }
  }
  flush();
  return blocks;
}

const INLINE = /(\[\d+\](?:\[\d+\])*|\*\*[^*]+\*\*|`[^`]+`|\*[^*\s][^*]*\*)/g;

export function renderInline(text: string, onCite?: (n: number) => void, valid?: Set<number>): ReactNode[] {
  return text.split(INLINE).map((part, i) => {
    if (!part) return null;
    if (/^\[\d+\]/.test(part)) {
      return [...part.matchAll(/\[(\d+)\]/g)].map((m, j) => {
        const n = Number(m[1]);
        if (valid && !valid.has(n)) return null;
        return (
          <button
            key={`${i}-${j}`}
            type="button"
            className="cite"
            aria-label={`Show source ${n}`}
            onClick={() => onCite?.(n)}
          >
            {n}
          </button>
        );
      });
    }
    if (part.startsWith("**")) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (part.startsWith("`")) return <code key={i} className="font-sans text-[0.9em] bg-ink/5 rounded px-1">{part.slice(1, -1)}</code>;
    if (part.startsWith("*")) return <em key={i}>{part.slice(1, -1)}</em>;
    return part;
  });
}

export function Markdown({
  text,
  onCite,
  valid,
  className = "prose-answer",
}: {
  text: string;
  onCite?: (n: number) => void;
  valid?: Set<number>;
  className?: string;
}) {
  return (
    <div className={className}>
      {parseBlocks(text).map((b, i) => {
        if (b.type === "h") {
          const H = b.level === 2 ? "h2" : "h3";
          return <H key={i}>{renderInline(b.text, onCite, valid)}</H>;
        }
        if (b.type === "p") return <p key={i}>{renderInline(b.text, onCite, valid)}</p>;
        const L = b.type;
        return (
          <L key={i}>
            {b.items.map((it, j) => (
              <li key={j}>{renderInline(it, onCite, valid)}</li>
            ))}
          </L>
        );
      })}
    </div>
  );
}
