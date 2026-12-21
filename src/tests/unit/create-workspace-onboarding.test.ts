import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));

vi.mock("next/headers", () => ({
  cookies: () => ({
    getAll: () => [],
    setAll: () => {},
  }),
}));

const { mockServerClient, mockServiceClient, boardInsertSpy, rpcSpy, getUserSpy } =
  vi.hoisted(() => {
    const boardSingle = vi.fn().mockResolvedValue({ data: { id: "board-test" }, error: null });
    const boardInsert = vi.fn().mockReturnValue({
      select: () => ({ single: boardSingle }),
    });

    const getUser = vi.fn();
    const rpc = vi.fn().mockResolvedValue({ data: "ws-test", error: null });

    const serverClient = {
      from: vi.fn(() => ({})),
      auth: { getUser },
      rpc,
    };

    const serviceClient = {
      from: vi.fn((table: string) => {
        if (table === "boards") return { insert: boardInsert };
        return {};
      }),
    };

    return {
      mockServerClient: serverClient,
      mockServiceClient: serviceClient,
      boardInsertSpy: boardInsert,
      rpcSpy: rpc,
      getUserSpy: getUser,
    };
  });

vi.mock("@/lib/supabase/server", () => ({
  createClient: () => mockServerClient,
  createServiceClient: () => mockServiceClient,
}));

const { createWorkspaceInDb } = await import(
  "@/features/boards/engine/actions/workspace-actions"
);

describe("createWorkspaceInDb", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getUserSpy.mockResolvedValue({
      data: { user: { id: "user-real-123" } },
      error: null,
    });
    rpcSpy.mockResolvedValue({ data: "ws-test", error: null });
  });

  it("creates a workspace through the authorized Region RPC and creates its starter board", async () => {
    await createWorkspaceInDb("Test Workspace", "org-test");

    expect(rpcSpy).toHaveBeenCalledWith("create_workspace_in_region", {
      p_name: "Test Workspace",
      p_region_id: "region-default",
      p_organization_id: "org-test",
      p_parent_workspace_id: null,
    });
    expect(boardInsertSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Manage workspace",
        organization_id: "org-test",
        workspace_id: "ws-test",
      }),
    );
  });

  it("refuses to create a workspace without an authenticated user", async () => {
    getUserSpy.mockResolvedValue({ data: { user: null }, error: null });
    await expect(createWorkspaceInDb("Test Workspace", "org-test")).rejects.toThrow(
      "You must be signed in to create a workspace.",
    );
    expect(rpcSpy).not.toHaveBeenCalled();
  });

  it("surfaces workspace RPC failures to the caller", async () => {
    rpcSpy.mockResolvedValue({ data: null, error: { message: "RPC failed" } });

    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(createWorkspaceInDb("Test Workspace", "org-test")).rejects.toThrow(
      "RPC failed",
    );

    expect(consoleErrorSpy).toHaveBeenCalledWith(
      "[createWorkspaceInDb] create_workspace_in_region failed:",
      { message: "RPC failed" },
    );

    consoleErrorSpy.mockRestore();
  });

  it("reports starter board creation failures instead of returning success-shaped data", async () => {
    boardInsertSpy.mockReturnValueOnce({
      select: () => ({
        single: () => Promise.resolve({ data: null, error: { message: "Board insert failed" } }),
      }),
    });
    await expect(createWorkspaceInDb("Test Workspace", "org-test")).rejects.toThrow(
      "Workspace created, but its starter board could not be created: Board insert failed",
    );
  });
});
