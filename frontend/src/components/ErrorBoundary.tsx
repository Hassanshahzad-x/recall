import { Component, type ReactNode } from "react";

/** Last line of defense: a render error shows a recoverable screen instead of a blank page. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error(error);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="flex min-h-screen flex-col items-center justify-center px-5 text-center" role="alert">
        <h1 className="text-xl font-semibold">This page hit an unexpected error</h1>
        <p className="mt-2 max-w-sm text-graphite">Your data is safe. Reload to continue where you left off.</p>
        <button className="btn-primary mt-6" onClick={() => location.reload()}>
          Reload
        </button>
      </div>
    );
  }
}
