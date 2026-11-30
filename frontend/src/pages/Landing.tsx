import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { api } from "../lib/api";
import { useMe, useSetSession } from "../lib/auth";
import { Markdown } from "../lib/markdown";
import { GroundingBadge, Logo, Spinner, ThemeToggle } from "../components/ui";

// The hero specimen is a real question over the bundled sample documents, so what visitors
// see here is exactly what the demo workspace produces, not an illustration.
const SPECIMEN = {
  question: "Does Cloudline's breach notification window meet our security policy?",
  answer:
    "No. Cloudline only has to notify you within 48 hours of *confirming* a breach [1], while your security policy requires vendors that handle Confidential data to notify you within 24 hours of *discovery* [2]. The contract window is both longer and starts later, so it falls short of the policy on two counts [1][2].",
  sources: [
    {
      n: 1,
      doc: "Cloudline Master Services Agreement",
      where: "5. Data Protection and Security",
      before: "",
      quote:
        "Provider will notify Customer of any confirmed security breach affecting Customer data within forty-eight (48) hours of confirming the breach.",
      after: " The notice will describe the nature of the breach, the data affected and the remediation steps taken.",
    },
    {
      n: 2,
      doc: "Information Security Policy",
      where: "5. Vendor and Third-Party Risk",
      before: "Vendors that store or process Confidential or Restricted data must: … ",
      quote: "Notify Halcyon of any security breach affecting Halcyon data within twenty-four (24) hours of discovery.",
      after: " Store Halcyon data only in approved regions (United States and European Union).",
    },
  ],
};

function Specimen() {
  const [active, setActive] = useState(1);
  const src = SPECIMEN.sources.find((s) => s.n === active)!;
  return (
    <div className="grid overflow-hidden rounded-xl border border-rule bg-surface md:grid-cols-[1.15fr_1fr]">
      <div className="p-6 sm:p-8">
        <p className="text-sm font-medium text-graphite">{SPECIMEN.question}</p>
        <Markdown text={SPECIMEN.answer} onCite={setActive} className="prose-answer mt-3 text-[18px]" />
        <div className="mt-4">
          <GroundingBadge grounding={{ level: "grounded", coverage: 1 }} />
        </div>
      </div>
      <div className="border-t border-rule bg-paper/70 p-6 sm:p-8 md:border-l md:border-t-0">
        <div className="mb-4 flex gap-1.5" role="tablist" aria-label="Sources">
          {SPECIMEN.sources.map((s) => (
            <button
              key={s.n}
              role="tab"
              aria-selected={s.n === active}
              onClick={() => setActive(s.n)}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${s.n === active ? "bg-ink text-paper" : "text-graphite hover:bg-ink/5"}`}
            >
              Source {s.n}
            </button>
          ))}
        </div>
        <div className="text-sm font-semibold">{src.doc}</div>
        <div className="text-xs text-graphite">{src.where}</div>
        <p key={active} className="mt-4 font-serif text-[16px] leading-[1.75] text-ink/75 motion-safe:animate-[fadein_.25s_ease-out]">
          {src.before}
          <span className="highlight text-ink">{src.quote}</span>
          {src.after}
        </p>
      </div>
    </div>
  );
}

const FEATURES = [
  {
    title: "Every claim is cited",
    body: "Recall searches your documents by meaning and by exact wording, then answers with a citation on each claim. Click one to read the passage.",
  },
  {
    title: "It says when it doesn't know",
    body: "Citations are checked after the answer is written. Unsupported ones are removed, and if your documents don't cover the question, Recall says so.",
  },
  {
    title: "Research briefs you approve",
    body: "Give it an objective. It drafts a research plan, waits for your edits and approval, then writes a cited brief from only the documents you chose.",
  },
  {
    title: "PDFs, Word, Markdown, text",
    body: "Each upload gets a summary, key dates and suggested questions. Page numbers carry through to every citation.",
  },
];

export function Landing() {
  const { data: user } = useMe();
  const setSession = useSetSession();
  const navigate = useNavigate();
  const [starting, setStarting] = useState(false);

  const startDemo = async () => {
    setStarting(true);
    try {
      setSession(await api.demo());
      navigate("/app/ask");
    } catch (e) {
      toast.error((e as Error).message);
      setStarting(false);
    }
  };

  return (
    <div className="min-h-screen">
      <header className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5">
        <Logo />
        <nav className="flex items-center gap-1">
          <ThemeToggle />
          {user ? (
            <Link to="/app/ask" className="btn-primary">
              Open Recall
            </Link>
          ) : (
            <>
              <Link to="/login" className="btn-ghost">
                Sign in
              </Link>
              <Link to="/signup" className="btn-quiet hidden sm:inline-flex">
                Create account
              </Link>
            </>
          )}
        </nav>
      </header>

      <main>
        <section className="mx-auto max-w-6xl px-5 pb-20 pt-10 sm:pt-16">
          <div className="max-w-3xl">
            <h1 className="text-[clamp(2.4rem,6vw,4.25rem)] font-semibold leading-[1.02] tracking-[-0.035em]">
              Answers you can check.
            </h1>
            <p className="mt-5 max-w-xl text-lg leading-relaxed text-graphite">
              Ask questions about your contracts, policies and reports. Every answer shows the exact passage it came
              from.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <button className="btn-primary h-11 px-5 text-[15px]" onClick={startDemo} disabled={starting}>
                {starting && <Spinner />}
                Try the sample workspace
              </button>
              <Link to="/signup" className="btn-quiet h-11 px-5 text-[15px]">
                Use your own documents
              </Link>
            </div>
            <p className="mt-3 text-sm text-graphite">No sign-up. The sample is deleted after 24 hours.</p>
          </div>

          <div className="mt-14">
            <Specimen />
            <p className="mt-3 text-center text-sm text-graphite">A real answer from the sample workspace. Click a number to see its source.</p>
          </div>
        </section>

        <section className="border-t border-rule bg-surface/60">
          <div className="mx-auto grid max-w-6xl gap-x-16 gap-y-10 px-5 py-16 md:grid-cols-2">
            {FEATURES.map((f) => (
              <div key={f.title} className="max-w-md">
                <h2 className="text-lg font-semibold tracking-tight">{f.title}</h2>
                <p className="mt-2 leading-7 text-graphite">{f.body}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="mx-auto max-w-6xl px-5 py-16">
          <div className="max-w-2xl">
            <h2 className="text-2xl font-semibold tracking-tight">Your documents stay yours</h2>
            <p className="mt-3 leading-7 text-graphite">
              Each workspace is private and every search is scoped to it on the server. Instructions hidden inside a file
              can't redirect the assistant. Deleting a document or your account removes its files, passages and history.
            </p>
            <button className="btn-primary mt-8" onClick={startDemo} disabled={starting}>
              Try the sample workspace
            </button>
          </div>
        </section>
      </main>

      <footer className="border-t border-rule">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-5 py-6 text-sm text-graphite">
          <Logo className="text-[15px] text-ink" />
          <Link to="/login" className="hover:text-ink">
            Sign in
          </Link>
        </div>
      </footer>
    </div>
  );
}
