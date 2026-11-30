import { Link } from "react-router-dom";
import { Logo } from "../components/ui";

export function NotFound() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center px-5 text-center">
      <Logo className="mb-10" />
      <h1 className="text-2xl font-semibold tracking-tight">This page doesn't exist</h1>
      <p className="mt-2 max-w-sm text-graphite">
        The link may be mistyped, or the item it pointed to was deleted.
      </p>
      <div className="mt-6 flex gap-2">
        <Link to="/app/ask" className="btn-primary">
          Go to Recall
        </Link>
        <Link to="/" className="btn-ghost">
          Home
        </Link>
      </div>
    </div>
  );
}
