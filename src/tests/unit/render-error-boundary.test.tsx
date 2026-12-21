import { describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { render, screen } from "@testing-library/react";

import { RenderErrorBoundary } from "@/components/shared/render-error-boundary";

function Boom(): ReactElement {
  throw new Error("intentional render failure");
}

describe("RenderErrorBoundary", () => {
  it("catches a render error and shows the message", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    render(
      <RenderErrorBoundary>
        <Boom />
      </RenderErrorBoundary>,
    );

    expect(screen.getByText("Render error in this component tree")).toBeInTheDocument();
    expect(screen.getByText("intentional render failure")).toBeInTheDocument();
    expect(spy).toHaveBeenCalled();

    spy.mockRestore();
  });
});