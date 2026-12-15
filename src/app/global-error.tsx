"use client";

import { useEffect } from "react";

/**
 * Last-resort boundary for failures in the root layout itself (which
 * `src/app/error.tsx` cannot catch). Must define its own <html>/<body> and
 * cannot rely on app styles or providers, so inline styles only.
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[app-error]", error);
  }, [error]);

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          fontFamily:
            "system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
          display: "flex",
          minHeight: "100vh",
          alignItems: "center",
          justifyContent: "center",
          padding: "24px",
          textAlign: "center",
        }}
      >
        <div>
          <h1 style={{ fontSize: "20px", fontWeight: 600, margin: "0 0 8px" }}>
            Something went wrong
          </h1>
          <p style={{ color: "#666", margin: "0 0 16px", maxWidth: "420px" }}>
            The app hit an unexpected error. Reloading usually clears it; if it
            keeps happening, share the reference below.
          </p>
          {error.digest ? (
            <p
              style={{
                color: "#666",
                fontFamily: "ui-monospace, monospace",
                fontSize: "12px",
                margin: "0 0 16px",
              }}
            >
              Reference: {error.digest}
            </p>
          ) : null}
          <button
            type="button"
            onClick={() => reset()}
            style={{
              border: "1px solid #d4d4d4",
              borderRadius: "6px",
              background: "transparent",
              padding: "8px 16px",
              fontSize: "14px",
              cursor: "pointer",
            }}
          >
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
