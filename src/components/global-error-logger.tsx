"use client";

import { useEffect, useRef, useState } from "react";

interface Diagnostic {
  message: string;
  stack?: string;
  componentStack?: string;
  source: string;
  args?: string[];
}

/**
 * Last-resort error capture. Render errors inside the app shell are handled by
 * RenderErrorBoundary, but anything thrown outside it (or before it mounts)
 * still lands here with React's component stack attached in development.
 */
export function GlobalErrorLogger() {
  const [diagnostic, setDiagnostic] = useState<Diagnostic | null>(null);
  const mounted = useRef(true);
  const renderCount = useRef(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (process.env.NODE_ENV === "production") return;

    const nativeError = console.error.bind(console);
    console.error = ((...args: unknown[]) => {
      const first = args[0];
      const allStrings = args
        .map((arg) => (typeof arg === "string" ? arg : String(arg)))
        .join("\n");

      // React logs the offending component tree separately from the error object.
      if (typeof first === "string" && first.includes("The above error occurred in the")) {
        const strings = args.filter((arg): arg is string => typeof arg === "string");
        const componentStack = strings.find(
          (arg) => arg.includes("\n at ") || /^at /.test(arg),
        );
        const errorMessage =
          first && typeof first === "object" && "message" in first
            ? String((first as { message?: unknown }).message ?? "")
            : "";
        const message =
          errorMessage ||
          strings.find((arg) => arg.includes("Rendered more hooks")) ||
          "Rendered more hooks than during the previous render";
        console.warn("[react-component-stack]", ...args);
        if (mounted.current && componentStack) {
          setTimeout(() => {
            setDiagnostic({ message, componentStack, source: "react component stack", args: strings });
          }, 0);
        }
        nativeError(...args);
        return;
      }

      // Catch any error mentioning hooks — this is our target error.
      if (allStrings.includes("hook") || allStrings.includes("Hook")) {
        console.warn("[hook-error-capture]", ...args);
        if (mounted.current) {
          const stack = args.find(
            (arg) => typeof arg === "object" && arg !== null && "stack" in arg,
          );
          setTimeout(() => {
            setDiagnostic({
              message: allStrings.includes("Rendered more hooks")
                ? "Rendered more hooks than during the previous render"
                : allStrings.slice(0, 200),
              stack: stack && typeof stack === "object" && "stack" in stack
                ? String((stack as { stack?: string }).stack)
                : undefined,
              componentStack: allStrings.includes("\n at ") || /^at /.test(allStrings)
                ? allStrings
                : undefined,
              source: "console.error hook capture",
              args: args.map((arg) => (typeof arg === "string" ? arg : String(arg))),
            });
          }, 0);
        }
      }

      nativeError(...args);
    }) as typeof console.error;

    return () => {
      console.error = nativeError;
    };
  }, []);

  useEffect(() => {
    const onError = (event: ErrorEvent) => {
      const error = event.error as (Error & { componentStack?: string }) | undefined;
      console.error("[global-error]", error ?? event.message, {
        componentStack: error?.componentStack,
        stack: error?.stack,
        filename: event.filename,
        lineno: event.lineno,
        colno: event.colno,
      });
      if (mounted.current) {
        setDiagnostic({
          message: error?.message ?? event.message,
          stack: error?.stack,
          componentStack: error?.componentStack,
          source: "window error",
        });
      }
    };

    const onRejection = (event: PromiseRejectionEvent) => {
      console.error("[global-unhandled-rejection]", event.reason);
      if (mounted.current) {
        setDiagnostic({
          message:
            event.reason instanceof Error ? event.reason.message : String(event.reason),
          stack: event.reason instanceof Error ? event.reason.stack : undefined,
          source: "unhandled rejection",
        });
      }
    };

    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);

  if (!diagnostic) return null;

  return (
    <div
      role="alert"
      className="fixed right-3 top-3 z-[10000] w-[min(32rem,calc(100vw-2rem))] rounded-lg border border-destructive/60 bg-background p-3 text-xs shadow-lg"
    >
      <div className="flex items-start justify-between gap-2">
        <p className="font-semibold text-destructive">Runtime error captured</p>
        <button
          type="button"
          onClick={() => setDiagnostic(null)}
          className="rounded border px-1.5 py-0.5 text-[10px] hover:bg-accent"
        >
          Close
        </button>
      </div>
      <p className="mt-1 break-words text-muted-foreground">{diagnostic.message}</p>
      {diagnostic.source && (
        <p className="mt-1 text-[10px] text-muted-foreground">Source: {diagnostic.source}</p>
      )}
      {diagnostic.componentStack && (
        <details className="mt-2" open>
          <summary className="cursor-pointer font-medium">Component stack</summary>
          <pre className="mt-1 whitespace-pre-wrap break-words text-[10px]">
            {diagnostic.componentStack}
          </pre>
        </details>
      )}
      {diagnostic.stack && (
        <details className="mt-2">
          <summary className="cursor-pointer font-medium">Error stack</summary>
          <pre className="mt-1 whitespace-pre-wrap break-words text-[10px]">{diagnostic.stack}</pre>
        </details>
      )}
      {diagnostic.args && diagnostic.args.length > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer font-medium">Raw console args</summary>
          <pre className="mt-1 whitespace-pre-wrap break-words text-[10px]">
            {diagnostic.args.join("\n")}
          </pre>
        </details>
      )}
    </div>
  );
}
