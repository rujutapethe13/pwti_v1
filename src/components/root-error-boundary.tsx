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
 * Sits above every provider in the root layout, so render errors in
 * WorkspaceProvider/UserProvider/StatusLabelMigration (which the shell
 * boundary does not cover) still produce React's component stack.
 */
export class RootErrorBoundary extends Component<Props, State> {
  state: State = { error: null, componentStack: null };

  static getDerivedStateFromError(error: Error): State {
    return { error, componentStack: null };
  }

  componentDidMount() {
    if (process.env.NODE_ENV !== "production") {
      console.warn("[root-boundary] mounted");
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const errorWithStack = error as Error & { componentStack?: string };
    const stack = info.componentStack ?? errorWithStack.componentStack ?? null;
    console.error("[root-render-error]", error);
    console.error("[root-render-error] componentStack:", stack);
    this.setState({ componentStack: stack });
  }

  render() {
    const { error, componentStack } = this.state;
    const badge =
      process.env.NODE_ENV !== "production" ? (
        <div className="fixed bottom-3 left-3 z-50 rounded-md bg-background/90 px-2 py-1 text-[10px] text-muted-foreground shadow">
          Diagnostics: root error boundary active
        </div>
      ) : null;

    if (!error) {
      return (
        <>
          {badge}
          {this.props.children}
        </>
      );
    }

    if (process.env.NODE_ENV !== "production") {
      return (
        <div className="m-4 rounded-lg border border-destructive/50 bg-background p-4 text-sm">
          <h1 className="text-base font-semibold text-destructive">
            Render error above the app shell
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