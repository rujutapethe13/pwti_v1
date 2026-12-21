"use client";

import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
  componentStack: string | null;
}

/**
 * Catches render errors anywhere in the app shell (including the workspace
 * panel) and surfaces React's component stack. Without this, a hook-order
 * violation only shows up as a generic message and the offending component
 * has to be guessed from the file that happened to be open.
 */
export class RenderErrorBoundary extends Component<Props, State> {
  state: State = { error: null, componentStack: null };

  static getDerivedStateFromError(error: Error): State {
    return { error, componentStack: null };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const errorWithStack = error as Error & { componentStack?: string };
    const stack = info.componentStack ?? errorWithStack.componentStack ?? null;
    console.error("[render-error]", error);
    console.error("[render-error] componentStack:", stack);
    this.setState({ componentStack: stack });
  }

  render() {
    const { error, componentStack } = this.state;
    if (!error) return this.props.children;

    if (process.env.NODE_ENV !== "production") {
      return (
        <div className="m-4 rounded-lg border border-destructive/50 bg-background p-4 text-sm">
          <h1 className="text-base font-semibold text-destructive">
            Render error in this component tree
          </h1>
          <p className="mt-1 text-muted-foreground">{error.message}</p>
          <details className="mt-2" open>
            <summary className="cursor-pointer font-medium">Component stack</summary>
            <pre className="mt-2 whitespace-pre-wrap break-words text-xs text-muted-foreground">
              {componentStack ?? "No component stack available"}
            </pre>
          </details>
          <details className="mt-2">
            <summary className="cursor-pointer font-medium">Error stack</summary>
            <pre className="mt-2 whitespace-pre-wrap break-words text-xs text-muted-foreground">
              {error.stack ?? "No stack available"}
            </pre>
          </details>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-3 rounded-md border px-3 py-1.5 text-xs hover:bg-accent"
          >
            Reload page
          </button>
        </div>
      );
    }

    return (
      <div className="m-4 rounded-lg border border-destructive/50 bg-background p-4 text-sm">
        <h1 className="font-semibold">Something went wrong</h1>
        <p className="mt-1 text-muted-foreground">Please reload the page.</p>
      </div>
    );
  }
}