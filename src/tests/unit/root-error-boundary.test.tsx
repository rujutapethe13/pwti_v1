import { describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { render, screen } from "@testing-library/react";

import { RootErrorBoundary } from "@/components/root-error-boundary";

function Boom(): ReactElement {
  throw new Error("root render failure");
}

describe("RootErrorBoundary", () => {
  it("catches errors from providers above the app shell", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    render(
      <RootErrorBoundary>
        <Boom />
      </RootErrorBoundary>,
    );

    expect(screen.getByText("Render error above the app shell")).toBeInTheDocument();
    expect(screen.getByText("root render failure")).toBeInTheDocument();
    expect(spy).toHaveBeenCalled();

    spy.mockRestore();
  });
});