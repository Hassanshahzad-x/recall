// Typed client for the Recall API. Same-origin (/api is proxied in dev, reverse-proxied in prod),
// so the httpOnly session cookie is sent automatically and never touched by JS.

export type User = { id: string; email: string; name: string; is_demo: boolean; created_at: string };

export type Doc = {
  id: string;
  title: string;
  filename: string;
  mime: string;
  size_bytes: number;
  status: "queued" | "processing" | "ready" | "failed";
  error: string | null;
  page_count: number | null;
  chunk_count: number;
  insights_status: "pending" | "done" | "skipped" | "failed";
  doc_type: string | null;
  summary: string | null;
  created_at: string;
  processed_at: string | null;
};

export type Insights = {
  summary: string;
  doc_type: string;
  key_points: string[];
  entities: { name: string; kind: string }[];
  key_dates: { date: string; description: string }[];
  suggested_questions: string[];
  truncated?: boolean;
  model?: string;
};

export type DocDetail = Doc & { insights: Insights | null; char_count: number };
export type Chunk = { id: string; ordinal: number; page: number | null; heading: string | null; text: string };

export type Source = {
  n: number;
  chunk_id: string;
  document_id: string;
  document_title: string;
  page: number | null;
  heading: string | null;
  text: string;
  score?: number;
  similarity?: number;
};

export type GroundingLevel = "grounded" | "partial" | "unverified" | "not_found" | "extractive";
export type Grounding = {
  level: GroundingLevel;
  coverage?: number;
  cited?: number[];
  mode?: "ai" | "extractive";
  model?: string | null;
};

export type Message = {
  id: string;
  role: "user" | "assistant";
  content: string;
  sources: Source[];
  grounding: Grounding | null;
  created_at: string;
};

export type Thread = { id: string; title: string; document_ids: string[]; created_at: string; updated_at: string };
export type ThreadDetail = Thread & { messages: Message[] };

export type BriefStatus = "planning" | "awaiting_approval" | "researching" | "completed" | "failed" | "cancelled";
export type Step = {
  id: string;
  question: string;
  rationale: string;
  status: "pending" | "done";
  attempts: number;
  finding: string | null;
  citations: number[];
  grounding: Grounding | null;
};
export type BriefEvent = { id: number; kind: string; message: string; data: Record<string, unknown> | null; created_at: string };
export type Brief = {
  id: string;
  title: string;
  objective: string;
  status: BriefStatus;
  mode: "ai" | "extractive";
  document_ids: string[];
  progress: { done: number; total: number };
  created_at: string;
  updated_at: string;
};
export type BriefDetail = Brief & {
  steps: Step[];
  report: string | null;
  sources: Source[];
  error: string | null;
  events: BriefEvent[];
};

export type Meta = {
  ai_enabled: boolean;
  answer_model: string | null;
  fast_model: string | null;
  embedding_model: string;
  max_upload_mb: number;
  demo_ttl_hours: number;
};
export type Usage = { documents: number; chunks: number; threads: number; briefs: number; storage_bytes: number };
export type Activity = { action: string; target: string | null; ip: string | null; created_at: string };
export type UploadResult = { uploaded: Doc[]; duplicates: Doc[]; rejected: { filename: string; reason: string }[] };

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

// Mutations must carry this header; the API rejects cross-site form posts without it (CSRF).
const CLIENT_HEADER = { "x-recall-client": "1" };

function detailMessage(body: unknown, status: number): string {
  const d = (body as { detail?: unknown })?.detail;
  if (typeof d === "string") return d;
  if (Array.isArray(d) && d[0]?.msg) return String(d[0].msg).replace(/^Value error, /, "");
  if (status === 429) return "Too many requests. Wait a minute and try again.";
  if (status >= 500) return "The server hit an error. Try again in a moment.";
  return `Request failed (${status})`;
}

export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: "same-origin",
      headers: { ...CLIENT_HEADER, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, "Can't reach the server. Check your connection.");
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, detailMessage(data, res.status));
  return data as T;
}

export const api = {
  me: () => request<User>("GET", "/auth/me"),
  login: (email: string, password: string) => request<User>("POST", "/auth/login", { email, password }),
  register: (name: string, email: string, password: string) =>
    request<User>("POST", "/auth/register", { name, email, password }),
  demo: () => request<User>("POST", "/auth/demo"),
  logout: () => request<void>("POST", "/auth/logout"),

  meta: () => request<Meta>("GET", "/meta"),
  usage: () => request<Usage>("GET", "/account/usage"),
  activity: () => request<Activity[]>("GET", "/account/activity"),
  updateProfile: (name: string) => request<void>("PATCH", "/account", { name }),
  deleteAccount: (password: string | null) => request<void>("DELETE", "/account", { password }),

  documents: (q = "") => request<{ items: Doc[]; total: number }>("GET", `/documents?limit=200${q ? `&q=${encodeURIComponent(q)}` : ""}`),
  document: (id: string) => request<DocDetail>("GET", `/documents/${id}`),
  chunks: (id: string) => request<Chunk[]>("GET", `/documents/${id}/chunks?limit=500`),
  deleteDocument: (id: string) => request<void>("DELETE", `/documents/${id}`),
  regenerateInsights: (id: string) => request<Doc>("POST", `/documents/${id}/insights`),
  search: (q: string) => request<Source[]>("GET", `/search?q=${encodeURIComponent(q)}`),

  threads: () => request<Thread[]>("GET", "/threads"),
  thread: (id: string) => request<ThreadDetail>("GET", `/threads/${id}`),
  createThread: (document_ids: string[] = []) => request<ThreadDetail>("POST", "/threads", { document_ids }),
  updateThread: (id: string, patch: { title?: string; document_ids?: string[] }) =>
    request<Thread>("PATCH", `/threads/${id}`, patch),
  deleteThread: (id: string) => request<void>("DELETE", `/threads/${id}`),

  briefs: () => request<Brief[]>("GET", "/briefs"),
  brief: (id: string) => request<BriefDetail>("GET", `/briefs/${id}`),
  createBrief: (objective: string, document_ids: string[]) =>
    request<BriefDetail>("POST", "/briefs", { objective, document_ids }),
  updatePlan: (id: string, steps: { id?: string; question: string; rationale?: string }[]) =>
    request<BriefDetail>("PUT", `/briefs/${id}/plan`, { steps }),
  approveBrief: (id: string) => request<BriefDetail>("POST", `/briefs/${id}/approve`),
  cancelBrief: (id: string) => request<BriefDetail>("POST", `/briefs/${id}/cancel`),
  resumeBrief: (id: string) => request<BriefDetail>("POST", `/briefs/${id}/resume`),
  deleteBrief: (id: string) => request<void>("DELETE", `/briefs/${id}`),
};

export const fileUrl = (docId: string, page?: number | null) =>
  `/api/documents/${docId}/file${page ? `#page=${page}` : ""}`;

/** Upload with real byte progress (fetch can't report upload progress; XHR can). */
export function uploadFiles(files: File[], onProgress: (fraction: number) => void): Promise<UploadResult> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    files.forEach((f) => form.append("files", f));
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/documents");
    xhr.setRequestHeader("x-recall-client", "1");
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      const data = (() => {
        try {
          return JSON.parse(xhr.responseText);
        } catch {
          return null;
        }
      })();
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new ApiError(xhr.status, detailMessage(data, xhr.status)));
    };
    xhr.onerror = () => reject(new ApiError(0, "Upload failed. Check your connection."));
    xhr.send(form);
  });
}

// ---------- streaming answers (Server-Sent Events over a POST) ----------

export type StreamEvent =
  | { event: "question"; data: Message }
  | { event: "sources"; data: Source[] }
  | { event: "delta"; data: { text: string } }
  | { event: "done"; data: Message }
  | { event: "error"; data: { message: string } };

/** Incremental SSE parser: feed it decoded chunks, get back complete events. */
export function createSseParser() {
  let buffer = "";
  return (chunk: string): StreamEvent[] => {
    buffer += chunk.replace(/\r\n/g, "\n");
    const out: StreamEvent[] = [];
    let idx;
    while ((idx = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      let event = "message";
      const data: string[] = [];
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      }
      if (!data.length) continue;
      try {
        out.push({ event, data: JSON.parse(data.join("\n")) } as StreamEvent);
      } catch {
        /* ignore malformed event */
      }
    }
    return out;
  };
}

export async function ask(threadId: string, content: string, onEvent: (e: StreamEvent) => void, signal?: AbortSignal) {
  let res: Response;
  try {
    res = await fetch(`/api/threads/${threadId}/messages`, {
      method: "POST",
      credentials: "same-origin",
      headers: { ...CLIENT_HEADER, "Content-Type": "application/json", Accept: "text/event-stream" },
      body: JSON.stringify({ content }),
      signal,
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") return;
    throw new ApiError(0, "Can't reach the server. Check your connection.");
  }
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => null);
    throw new ApiError(res.status, detailMessage(data, res.status));
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  const parse = createSseParser();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    parse(value).forEach(onEvent);
  }
}

// ---------- formatting ----------

export const formatBytes = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`;

export function timeAgo(iso: string): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}
