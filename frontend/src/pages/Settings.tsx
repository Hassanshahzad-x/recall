import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, formatBytes, timeAgo } from "../lib/api";
import { useMe, useMeta, useSetSession } from "../lib/auth";
import { Dialog, Skeleton, Spinner } from "../components/ui";

const ACTION_LABEL: Record<string, string> = {
  register: "Account created",
  login: "Signed in",
  login_failed: "Failed sign-in attempt",
  demo_started: "Sample workspace created",
  document_uploaded: "Uploaded a document",
  document_deleted: "Deleted a document",
  brief_created: "Started a brief",
  brief_approved: "Approved a research plan",
};

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="grid gap-4 border-t border-rule py-8 md:grid-cols-[14rem_1fr] md:gap-10">
      <h2 className="font-semibold">{title}</h2>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

export function Settings() {
  const { data: user } = useMe();
  const { data: meta } = useMeta();
  const qc = useQueryClient();
  const setSession = useSetSession();
  const navigate = useNavigate();
  const usage = useQuery({ queryKey: ["usage"], queryFn: api.usage });
  const activity = useQuery({ queryKey: ["activity"], queryFn: api.activity });
  const [saving, setSaving] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  if (!user) return null;

  const saveName = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const name = String(new FormData(e.currentTarget).get("name")).trim();
    setSaving(true);
    try {
      await api.updateProfile(name);
      qc.setQueryData(["me"], { ...user, name });
      toast.success("Name saved");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const deleteAccount = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const password = user.is_demo ? null : String(new FormData(e.currentTarget).get("password"));
    setDeleting(true);
    setDeleteError(null);
    try {
      await api.deleteAccount(password);
      setSession(null);
      navigate("/");
      toast.success("Your account and all its data were deleted");
    } catch (err) {
      setDeleteError((err as Error).message);
      setDeleting(false);
    }
  };

  const u = usage.data;
  return (
    <div className="mx-auto max-w-4xl px-5 py-8">
      <h1 className="mb-6 text-2xl font-semibold tracking-tight">Settings</h1>

      <Section title="Profile">
        <form onSubmit={saveName} className="flex max-w-md items-end gap-2">
          <div className="flex-1">
            <label htmlFor="name" className="label">
              Name
            </label>
            <input id="name" name="name" defaultValue={user.name} required maxLength={120} className="field" />
          </div>
          <button className="btn-quiet h-10" disabled={saving}>
            {saving && <Spinner />}
            Save
          </button>
        </form>
        {!user.is_demo && <p className="mt-3 text-sm text-graphite">{user.email}</p>}
      </Section>

      <Section title="AI">
        {meta ? (
          <dl className="grid max-w-lg grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
            <dt className="text-graphite">Answers and briefs</dt>
            <dd>{meta.ai_enabled ? meta.answer_model : "Off: answers are quoted passages"}</dd>
            <dt className="text-graphite">Document overviews</dt>
            <dd>{meta.ai_enabled ? meta.fast_model : "Off"}</dd>
            <dt className="text-graphite">Search</dt>
            <dd>{meta.embedding_model.split("/").pop()} (local) and keyword search</dd>
          </dl>
        ) : (
          <Skeleton className="h-16 max-w-lg" />
        )}
        {meta && !meta.ai_enabled && (
          <p className="mt-4 max-w-lg text-sm text-graphite">
            Set <code className="rounded bg-ink/5 px-1">ANTHROPIC_API_KEY</code> on the server to turn on AI answers.
          </p>
        )}
      </Section>

      <Section title="Usage">
        {u ? (
          <dl className="grid max-w-lg grid-cols-2 gap-4 sm:grid-cols-3">
            {[
              ["Documents", u.documents],
              ["Passages indexed", u.chunks.toLocaleString()],
              ["Storage", formatBytes(u.storage_bytes)],
              ["Conversations", u.threads],
              ["Briefs", u.briefs],
            ].map(([k, v]) => (
              <div key={k as string}>
                <dt className="text-sm text-graphite">{k}</dt>
                <dd className="text-lg font-semibold">{v}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <Skeleton className="h-16 max-w-lg" />
        )}
      </Section>

      <Section title="Recent activity">
        {activity.data?.length ? (
          <ul className="max-w-lg divide-y divide-rule text-sm">
            {activity.data.slice(0, 12).map((a, i) => (
              <li key={i} className="flex justify-between gap-4 py-2">
                <span className={a.action === "login_failed" ? "text-bad" : ""}>{ACTION_LABEL[a.action] ?? a.action.replace(/_/g, " ")}</span>
                <span className="shrink-0 text-graphite">{timeAgo(a.created_at)}</span>
              </li>
            ))}
          </ul>
        ) : activity.isLoading ? (
          <Skeleton className="h-24 max-w-lg" />
        ) : (
          <p className="text-sm text-graphite">No activity yet.</p>
        )}
      </Section>

      <Section title="Delete account">
        <p className="max-w-lg text-sm text-graphite">Removes your documents, conversations and briefs. This can't be undone.</p>
        <button className="btn-quiet mt-4 text-bad" onClick={() => setDeleteOpen(true)}>
          Delete account
        </button>
      </Section>

      <Dialog open={deleteOpen} onClose={() => setDeleteOpen(false)} title="Delete your account?">
        <form onSubmit={deleteAccount}>
          <p className="text-graphite">
            All {u?.documents ?? ""} documents, {u?.threads ?? ""} conversations and {u?.briefs ?? ""} briefs will be permanently deleted.
          </p>
          {!user.is_demo && (
            <div className="mt-4">
              <label htmlFor="del-password" className="label">
                Enter your password to confirm
              </label>
              <input id="del-password" name="password" type="password" required className="field" autoComplete="current-password" />
            </div>
          )}
          {deleteError && (
            <p role="alert" className="mt-3 text-sm text-bad">
              {deleteError}
            </p>
          )}
          <div className="mt-6 flex justify-end gap-2">
            <button type="button" className="btn-quiet" onClick={() => setDeleteOpen(false)}>
              Cancel
            </button>
            <button className="btn-danger" disabled={deleting}>
              {deleting && <Spinner />}
              Delete account
            </button>
          </div>
        </form>
      </Dialog>
    </div>
  );
}
