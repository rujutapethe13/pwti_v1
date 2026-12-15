import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getUserOrganizationId: vi.fn(),
  getUserWorkspaces: vi.fn(),
  createServiceClient: vi.fn(),
  query: {
    select: vi.fn(),
    eq: vi.fn(),
    in: vi.fn(),
    then: vi.fn(),
  },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/organization", () => ({
  getUserOrganizationId: mocks.getUserOrganizationId,
}));
vi.mock("@/lib/workspace-access", () => ({
  getUserWorkspaces: mocks.getUserWorkspaces,
}));
vi.mock("@/lib/supabase/server", () => ({
  createServiceClient: mocks.createServiceClient,
}));

const { intersectBoardIds, resolveOverviewWorkspaceScope } = await import(
  "@/lib/workspace-scope-server"
);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUserOrganizationId.mockResolvedValue("org-1");
  mocks.getUserWorkspaces.mockResolvedValue([
    { id: "ws-1", name: "One", slug: "one", organizationId: "org-1", canView: true, canEdit: false },
    { id: "ws-2", name: "Two", slug: "two", organizationId: "org-1", canView: true, canEdit: false },
  ]);
  mocks.query.select.mockReturnThis();
  mocks.query.eq.mockReturnThis();
  mocks.query.in.mockReturnThis();
  mocks.query.then.mockImplementation((resolve?: (value: unknown) => unknown) =>
    Promise.resolve({ data: [{ id: "board-1" }], error: null }).then(resolve),
  );
  mocks.createServiceClient.mockResolvedValue({
    from: () => mocks.query,
  });
});

describe("resolveOverviewWorkspaceScope", () => {
  it("uses only the permitted workspace selected by the request", async () => {
    const scope = await resolveOverviewWorkspaceScope("ws-2");

    expect(scope.workspaceIds).toEqual(["ws-2"]);
    expect(scope.boardIds).toEqual(["board-1"]);
    expect(mocks.query.in).toHaveBeenCalledWith("workspace_id", ["ws-2"]);
  });

  it("falls back to accessible workspaces for an invalid workspace id", async () => {
    const scope = await resolveOverviewWorkspaceScope("not-accessible");

    expect(scope.invalidWorkspace).toBe(true);
    expect(scope.workspaceIds).toEqual(["ws-1", "ws-2"]);
    expect(mocks.query.in).toHaveBeenCalledWith("workspace_id", ["ws-1", "ws-2"]);
  });

  it("returns an empty scope when the caller has no accessible workspaces", async () => {
    mocks.getUserWorkspaces.mockResolvedValue([]);

    const scope = await resolveOverviewWorkspaceScope("all");

    expect(scope.workspaceIds).toEqual([]);
    expect(scope.boardIds).toEqual([]);
    expect(mocks.createServiceClient).not.toHaveBeenCalled();
  });
});

describe("intersectBoardIds", () => {
  it("drops board ids outside the server-authorized set", () => {
    expect(intersectBoardIds(["board-1", "foreign-board"], ["board-1", "board-2"])).toEqual([
      "board-1",
    ]);
  });
});
