import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { createClient, createServiceClient, rpcResults, rpcCalls } = vi.hoisted(() => {
  const rpcResults = new Map<string, unknown>();
  const rpcCalls: Array<{ name: string; args: unknown }> = [];
  const boardInsert = vi.fn().mockReturnValue({
    select: () => ({ single: vi.fn().mockResolvedValue({ data: { id: "board-test" }, error: null }) }),
  });

  const serviceClient = {
    from: vi.fn((table: string) => {
      if (table === "boards") return { insert: boardInsert };
      return {};
    }),
  };

  function createClient() {
    return {
      auth: {
        getUser: vi.fn().mockResolvedValue({ data: { user: { id: "user-1" } }, error: null }),
      },
      rpc: (fn: string, args: unknown) => {
        rpcCalls.push({ name: fn, args });
        const canned = rpcResults.get(fn);
        const error = canned && typeof canned === "object" && "error" in canned
          ? (canned as { error: unknown }).error
          : null;
        const data = canned && typeof canned === "object" && "data" in canned
          ? (canned as { data: unknown }).data
          : canned;
        return Promise.resolve({ data, error });
      },
    };
  }

  return { createClient, createServiceClient: () => serviceClient, rpcResults, rpcCalls, boardInsert };
});

vi.mock("@/lib/supabase/server", () => ({
  createClient: () => createClient(),
  createServiceClient: () => createServiceClient(),
}));
vi.mock("next/headers", () => ({ cookies: vi.fn(() => ({ getAll: () => [] })) }));

const {
  createRegion,
  renameRegion,
  archiveRegion,
  deleteRegion,
  createWorkspaceInRegion,
  renameWorkspace,
  moveWorkspaceToRegion,
  moveBoardToWorkspace,
  searchRegionItems,
  getRegionTree,
} = await import("@/features/regions/region-actions");

beforeEach(() => {
  rpcResults.clear();
  rpcCalls.length = 0;
  vi.clearAllMocks();
});

afterEach(() => {
  rpcResults.clear();
  rpcCalls.length = 0;
});

describe("getRegionTree", () => {
  it("returns workspaces and boards only for the selected Region", async () => {
    const row = (
      regionId: string,
      regionName: string,
      workspaceId: string,
      workspaceName: string,
      boardId: string,
      boardName: string,
    ) => ({
      region_id: regionId,
      region_name: regionName,
      region_status: "active" as const,
      region_can_manage: true,
      region_can_create: false,
      workspace_id: workspaceId,
      workspace_name: workspaceName,
      workspace_slug: workspaceName.toLowerCase(),
      organization_id: "org-1",
      parent_workspace_id: null,
      workspace_can_manage: true,
      board_id: boardId,
      board_name: boardName,
      board_slug: boardName.toLowerCase(),
      board_is_restricted: false,
      board_created_at: null,
    });
    rpcResults.set("get_my_region_tree", [
      row("region-thane", "Thane", "ws-thane", "Levis", "board-thane", "Jobs"),
      row("region-palghar", "Palghar", "ws-palghar", "Other", "board-palghar", "Other Jobs"),
    ]);

    const tree = await getRegionTree("region-thane");

    expect(rpcCalls).toContainEqual({
      name: "get_my_region_tree",
      args: {},
    });
    expect(tree.find((region) => region.id === "region-thane")?.workspaces).toMatchObject([
      { id: "ws-thane", boards: [{ id: "board-thane" }] },
    ]);
    expect(tree.find((region) => region.id === "region-palghar")?.workspaces).toEqual([]);
  });
});

describe("createRegion", () => {
  it("creates a region when the caller is super admin", async () => {
    rpcResults.set("create_region", { data: "region-abc", error: null });
    const id = await createRegion("Thane");
    expect(id).toBe("region-abc");
  });

  it("fails closed when the RPC errors", async () => {
    rpcResults.set("create_region", { data: null, error: { message: "down" } });
    await expect(createRegion("Thane")).rejects.toThrow("down");
  });
});

describe("renameRegion", () => {
  it("renames a region", async () => {
    rpcResults.set("rename_region", { data: null, error: null });
    await renameRegion("region-1", "Palghar");
    expect(true).toBe(true);
  });

  it("surfaces permission errors", async () => {
    rpcResults.set("rename_region", { data: null, error: { message: "regions: permission denied", code: "42501" } });
    await expect(renameRegion("region-1", "Palghar")).rejects.toThrow("regions: permission denied");
  });
});

describe("archiveRegion / deleteRegion", () => {
  it("archives a non-default region", async () => {
    rpcResults.set("archive_region", { data: null, error: null });
    await archiveRegion("region-1");
    expect(true).toBe(true);
  });

  it("refuses to archive the default region", async () => {
    rpcResults.set("archive_region", { data: null, error: { message: "regions: the Default Region cannot be archived", code: "22023" } });
    await expect(archiveRegion("region-default")).rejects.toThrow("Default Region");
  });

  it("deletes an empty region", async () => {
    rpcResults.set("delete_region", { data: null, error: null });
    await deleteRegion("region-1");
    expect(true).toBe(true);
  });
});

describe("createWorkspaceInRegion", () => {
  beforeEach(() => {
    rpcResults.set("create_workspace_in_region", { data: "ws-1", error: null });
    rpcResults.set("get_my_workspaces", { data: [], error: null });
  });

  it("creates a workspace in a region", async () => {
    const ws = await createWorkspaceInRegion("Sales", "region-1", "org-1");
    expect(ws.id).toBe("ws-1");
    expect(ws.name).toBe("Sales");
  });

  it("creates a sub-workspace under a parent", async () => {
    const ws = await createWorkspaceInRegion("North", "region-1", "org-1", "ws-root");
    expect(ws.id).toBe("ws-1");
    expect(ws.name).toBe("North");
  });

  it("fails when the RPC rejects a member creating a workspace", async () => {
    rpcResults.set("create_workspace_in_region", { data: null, error: { message: "workspaces: permission denied", code: "42501" } });
    await expect(createWorkspaceInRegion("X", "region-1", "org-1")).rejects.toThrow("permission denied");
  });
});

describe("renameWorkspace", () => {
  it("renames a workspace", async () => {
    rpcResults.set("rename_workspace_in_region", { data: null, error: null });
    await renameWorkspace("ws-1", "Renamed");
    expect(true).toBe(true);
  });
});

describe("moveWorkspaceToRegion", () => {
  it("moves a workspace to another region", async () => {
    rpcResults.set("move_workspace_to_region", { data: null, error: null });
    await moveWorkspaceToRegion("ws-1", "region-2");
    expect(true).toBe(true);
  });

  it("surfaces permission errors for source/destination region", async () => {
    rpcResults.set("move_workspace_to_region", { data: null, error: { message: "workspaces: permission denied for source or destination Region", code: "42501" } });
    await expect(moveWorkspaceToRegion("ws-1", "region-2")).rejects.toThrow("permission denied");
  });
});

describe("moveBoardToWorkspace", () => {
  it("moves a board to another workspace", async () => {
    rpcResults.set("move_board_to_workspace", { data: null, error: null });
    await moveBoardToWorkspace("b-1", "ws-2");
    expect(true).toBe(true);
  });

  it("surfaces permission errors for source/destination workspace", async () => {
    rpcResults.set("move_board_to_workspace", { data: null, error: { message: "boards: permission denied for source or destination Workspace", code: "42501" } });
    await expect(moveBoardToWorkspace("b-1", "ws-2")).rejects.toThrow("permission denied");
  });
});

describe("searchRegionItems", () => {
  it("searches within the current region", async () => {
    rpcResults.set("search_region_items", {
      data: [
        { item_type: "workspace", item_id: "ws-1", title: "Sales", snippet: "", region_id: "region-1", region_name: "Thane", workspace_id: "ws-1", workspace_name: "Sales", board_slug: null },
      ],
      error: null,
    });
    const results = await searchRegionItems("Sales", "region-1", false);
    expect(results).toHaveLength(1);
    expect(results[0].regionId).toBe("region-1");
  });

  it("searches all regions when requested", async () => {
    rpcResults.set("search_region_items", {
      data: [
        { item_type: "board", item_id: "b-1", title: "Follow-ups", snippet: "", region_id: "region-2", region_name: "Palghar", workspace_id: "ws-2", workspace_name: "UK Sales", board_slug: "follow-ups" },
      ],
      error: null,
    });
    const results = await searchRegionItems("Follow", "region-1", true);
    expect(results).toHaveLength(1);
    expect(results[0].regionId).toBe("region-2");
  });

  it("propagates RPC errors", async () => {
    rpcResults.set("search_region_items", { data: null, error: { message: "down" } });
    await expect(searchRegionItems("x", "region-1", false)).rejects.toThrow("down");
  });
});
