import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, configure } from "@testing-library/react";

configure({ asyncUtilTimeout: 5000 });

const h = vi.hoisted(() => {
  type MockWorkspace = {
    id: string;
    name: string;
    slug: string;
    organizationId: string;
    parentWorkspaceId: string | null;
    canManage: boolean;
    boards: unknown[];
    children: MockWorkspace[];
  };

  const workspace = (id: string, name: string, parentWorkspaceId: string | null = null): MockWorkspace => ({
    id,
    name,
    slug: id,
    organizationId: "org",
    parentWorkspaceId,
    canManage: true,
    boards: [],
    children: [],
  });

  const region = (id: string, name: string, workspaces: MockWorkspace[]) => ({
    id,
    name,
    status: "active" as const,
    canManage: true,
    canCreateRegion: true,
    workspaces,
  });

  const r1 = [region("r1", "Region One", [workspace("ws1", "Workspace One")])];
  const r2 = [
    region("r2", "Region Two", [
      workspace("ws2", "Workspace Two"),
      workspace("ws3", "Workspace Three"),
    ]),
  ];

  const resetTree = () => {
    r1[0].workspaces.length = 0;
    r1[0].workspaces.push(workspace("ws1", "Workspace One"));
    r2[0].workspaces.length = 0;
    r2[0].workspaces.push(workspace("ws2", "Workspace Two"), workspace("ws3", "Workspace Three"));
  };

  const dbWorkspaces = [
    { id: "ws1", organization_id: "org", name: "Workspace One", slug: "workspace-one", description: "", type: "workspace" },
    { id: "ws2", organization_id: "org", name: "Workspace Two", slug: "workspace-two", description: "", type: "workspace" },
    { id: "ws3", organization_id: "org", name: "Workspace Three", slug: "workspace-three", description: "", type: "workspace" },
  ];

  const chain = {
    select: vi.fn(() => chain),
    eq: vi.fn(() => chain),
    single: vi.fn(async () => ({ data: { role: "owner", role_id: null }, error: null })),
    maybeSingle: vi.fn(async () => ({ data: null, error: null })),
    insert: vi.fn(() => ({ select: () => ({ single: vi.fn(async () => ({ data: null, error: null })) }) })),
  };

  const rpc = vi.fn(async (name: string) => {
    if (name === "get_my_workspaces") return { data: dbWorkspaces, error: null };
    if (name === "get_my_boards") return { data: [], error: null };
    return { data: null, error: null };
  });

  const createClient = vi.fn(() => ({
    rpc,
    from: vi.fn(() => chain),
    auth: { getUser: vi.fn(async () => ({ data: { user: { id: "user-1" } }, error: null })) },
    getChannels: vi.fn(() => []),
    removeChannel: vi.fn(),
    channel: vi.fn(() => ({
      on: vi.fn(() => ({ subscribe: vi.fn(() => ({ unsubscribe: vi.fn() })) })),
    })),
  }));

  const getRegionTree = vi.fn(async (regionId: string) => {
    if (regionId === "r2") {
      return [
        region("r2", "Region Two", r2[0].workspaces.map((workspace) => ({ ...workspace, children: workspace.children.map((child) => ({ ...child })) }))),
      ];
    }
    return [region("r1", "Region One", r1[0].workspaces.map((workspace) => ({ ...workspace })))];
  });

  const createWorkspaceInDb = vi.fn(
    async (name: string, _organizationId: string | null) => {
      const created = workspace("ws4", name);
      r2[0].workspaces.push(created);
      return {
        ...created,
        color: "#666666",
        content: [],
        agents: [],
      };
    },
  );

  return { createClient, createWorkspaceInDb, getRegionTree, resetTree, rpc };
});

vi.mock("@/lib/supabase/client", () => ({
  createClient: h.createClient,
  supabase: h.createClient(),
}));

vi.mock("@/hooks/use-boot-sync", () => ({
  useBootIdSync: () => ({ bootId: "boot-test", ready: true, result: { bootId: "boot-test", reset: false, reason: "ok" } }),
}));

vi.mock("@/features/boards/engine/actions", () => ({
  createWorkspaceInDb: h.createWorkspaceInDb,
  renameBoard: vi.fn(async () => ({ success: true })),
  renameWorkspaceInDb: vi.fn(async () => ({ success: true })),
  deleteWorkspaceInDb: vi.fn(async () => ({ success: true })),
  purgeDeletedWorkspaces: vi.fn(async () => {}),
  createBoard: vi.fn(async () => ({ data: null, error: null })),
}));

vi.mock("@/features/boards/engine/actions/board-actions", () => ({
  renameBoard: vi.fn(async () => ({ success: true })),
  deleteBoard: vi.fn(async () => ({ success: true })),
}));

vi.mock("@/features/boards/engine/actions/create", () => ({
  createBoardWithDefaults: vi.fn(async () => ({ board: { id: "board-new", name: "New Board", slug: "new-board" }, error: null })),
  createBoardFromTemplate: vi.fn(async () => ({ board: { id: "board-new", name: "New Board", slug: "new-board" }, error: null })),
  createMultiLevelBoard: vi.fn(async () => ({ board: { id: "board-new", name: "New Board", slug: "new-board" }, error: null })),
  createDashboardBoard: vi.fn(async () => ({ board: { id: "board-new", name: "New Board", slug: "new-board" }, error: null })),
}));

vi.mock("@/features/regions/region-actions", () => ({
  getRegionTree: h.getRegionTree,
  createRegion: vi.fn(async () => "r3"),
  renameRegion: vi.fn(async () => {}),
  archiveRegion: vi.fn(async () => {}),
  deleteRegion: vi.fn(async () => {}),
  getBoardRegionBySlug: vi.fn(async () => null),
  searchRegionItems: vi.fn(async () => []),
  moveBoardToWorkspace: vi.fn(async () => ({})),
}));

vi.mock("@/features/regions/region-move-actions", () => ({
  listMoveTargetRegions: vi.fn(async () => []),
  moveWorkspacesToRegion: vi.fn(async () => ({ roots: 0 })),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn(), forward: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => "/workspace",
}));

vi.mock("@/lib/user-context", () => {
  const user = {
    id: "user-1",
    name: "Test User",
    email: "test@example.com",
    fullName: "Test User",
    avatarUrl: null,
  };
  const permissions = { canManageMembers: true, canEdit: true, isOwner: true };
  return {
    UserProvider: ({ children }: { children: React.ReactNode }) => children,
    useCurrentUser: () => ({ user }),
    useUser: () => ({ user, loading: false, error: null, permissions }),
    userInitials: (name: string | null, email: string | null) =>
      (name ?? email ?? "U").charAt(0).toUpperCase(),
  };
});

import { RegionTreeProvider, useRegionTreeContext } from "@/features/regions/region-tree-context";
import { RegionActionDialog } from "@/features/regions/region-action-dialog";
import { RegionWorkspaceGate } from "@/features/regions/region-workspace-gate";
import { AppShell } from "@/components/shared/app-shell";
import { WorkspaceProvider } from "@/lib/workspace-context";
import { WorkspacePanel } from "@/components/shared/workspace-panel";
import WorkspacePage from "@/app/workspace/page";

function Harness() {
  const tree = useRegionTreeContext();
  const r2 = tree.regions.find((region) => region.id === "r2");
  return (
    <>
      <button onClick={() => tree.switchRegion("r2")}>switch-r2</button>
      <button
        onClick={() =>
          tree.openDialog({
            kind: "create-workspace",
            region: r2!,
            parentWorkspaceId: null,
          })
        }
      >
        open-create
      </button>
      <button onClick={() => void tree.confirmDialog("New WS")}>submit-create</button>
      <button onClick={() => tree.switchWorkspace("ws2")}>select-ws2</button>
      <WorkspacePanel />
    </>
  );
}

function App() {
  return (
    <WorkspaceProvider>
      <RegionTreeProvider>
        <Harness />
      </RegionTreeProvider>
    </WorkspaceProvider>
  );
}

function PageApp() {
  return (
    <WorkspaceProvider>
      <RegionTreeProvider>
        <HarnessPage />
      </RegionTreeProvider>
    </WorkspaceProvider>
  );
}

function HarnessPage() {
  const tree = useRegionTreeContext();
  const r2 = tree.regions.find((region) => region.id === "r2");
  return (
    <>
      <button onClick={() => tree.switchRegion("r2")}>switch-r2</button>
      <button
        onClick={() =>
          tree.openDialog({
            kind: "create-workspace",
            region: r2!,
            parentWorkspaceId: null,
          })
        }
      >
        open-create
      </button>
      <button onClick={() => void tree.confirmDialog("New WS")}>submit-create</button>
      <button onClick={() => tree.switchWorkspace("ws2")}>select-ws2</button>
      <RegionActionDialog
        request={tree.dialog}
        onCancel={tree.closeDialog}
        onConfirm={(value) => void tree.confirmDialog(value)}
      />
      <RegionWorkspaceGate>
        <WorkspacePage />
      </RegionWorkspaceGate>
    </>
  );
}

function ShellHarness() {
  const tree = useRegionTreeContext();
  const r2 = tree.regions.find((region) => region.id === "r2");
  return (
    <>
      <button onClick={() => tree.switchRegion("r2")}>switch-r2</button>
      <button
        onClick={() =>
          tree.openDialog({
            kind: "create-workspace",
            region: r2!,
            parentWorkspaceId: null,
          })
        }
      >
        open-create
      </button>
      <button onClick={() => void tree.confirmDialog("New WS")}>submit-create</button>
      <button onClick={() => tree.switchWorkspace("ws2")}>select-ws2</button>
      <WorkspacePage />
    </>
  );
}

function ShellApp() {
  return (
    <WorkspaceProvider>
      <AppShell>
        <ShellHarness />
      </AppShell>
    </WorkspaceProvider>
  );
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api/favorites")) {
      return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.includes("/api/members")) {
      return new Response(JSON.stringify({ success: true, members: [], pending_invites: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({}), { status: 200, headers: { "content-type": "application/json" } });
  }));
  h.createWorkspaceInDb.mockClear();
  h.getRegionTree.mockClear();
  h.resetTree();
});

describe("real workspace/region flow", () => {
  it("survives region switch, workspace creation through the real provider, and re-selection", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );

    await waitFor(() => expect(screen.getByText("Workspace One")).toBeInTheDocument());

    await act(async () => {
      screen.getByText("switch-r2").click();
    });
    await waitFor(() => expect(screen.getByText("Region Two")).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText("Workspace Two")).toBeInTheDocument());

    await act(async () => {
      screen.getByText("open-create").click();
    });
    await waitFor(() => expect(screen.getByText("Create new workspace")).toBeInTheDocument());

    await act(async () => {
      screen.getByText("submit-create").click();
    });
    await waitFor(() => expect(h.createWorkspaceInDb).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText("New WS")).toBeInTheDocument());

    await act(async () => {
      screen.getByText("select-ws2").click();
    });
    await waitFor(() => expect(screen.getByText("Workspace Two")).toBeInTheDocument());

    // The refresh triggered by the create/switch cycle must settle instead of
    // re-switching away from the workspace the user selected.
    const callsAfterSettling = h.getRegionTree.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(h.getRegionTree.mock.calls.length).toBe(callsAfterSettling);

    expect(
      errorSpy.mock.calls.some((args) =>
        args.some((arg) => String(arg).includes("Rendered more hooks")),
      ),
    ).toBe(false);

    errorSpy.mockRestore();
  }, 20000);

  it("renders the workspace page through the real providers and survives the flow", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    render(
      <StrictMode>
        <PageApp />
      </StrictMode>,
    );

    await waitFor(() => expect(screen.getByText("Welcome to Workspace One")).toBeInTheDocument());

    await act(async () => {
      screen.getByText("switch-r2").click();
    });
    await waitFor(() => expect(screen.getByText("Welcome to Workspace Two")).toBeInTheDocument());

    await act(async () => {
      screen.getByText("open-create").click();
    });
    await waitFor(() => expect(screen.getByText("Create new workspace")).toBeInTheDocument());

    await act(async () => {
      screen.getByText("submit-create").click();
    });
    await waitFor(() => expect(h.createWorkspaceInDb).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText("New WS")).toBeInTheDocument());

    await act(async () => {
      screen.getByText("select-ws2").click();
    });
    await waitFor(() => expect(screen.getByText("Welcome to Workspace Two")).toBeInTheDocument());

    const callsAfterSettling = h.getRegionTree.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(h.getRegionTree.mock.calls.length).toBe(callsAfterSettling);

    expect(
      errorSpy.mock.calls.some((args) =>
        args.some((arg) => String(arg).includes("Rendered more hooks")),
      ),
    ).toBe(false);

    errorSpy.mockRestore();
  }, 20000);

  it("renders the app shell with the real providers and survives the flow", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    render(
      <StrictMode>
        <ShellApp />
      </StrictMode>,
    );

    await waitFor(() => expect(screen.getByText("Welcome to Workspace One")).toBeInTheDocument());

    await act(async () => {
      screen.getByText("switch-r2").click();
    });
    await waitFor(() => expect(screen.getByText("Welcome to Workspace Two")).toBeInTheDocument());

    await act(async () => {
      screen.getByText("open-create").click();
    });
    await waitFor(() => expect(screen.getByText("Create new workspace")).toBeInTheDocument());

    await act(async () => {
      screen.getByText("submit-create").click();
    });
    await waitFor(() => expect(h.createWorkspaceInDb).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByText("Welcome to New WS")).toBeInTheDocument());

    await act(async () => {
      screen.getByText("select-ws2").click();
    });
    await waitFor(() => expect(screen.getByText("Welcome to Workspace Two")).toBeInTheDocument());

    const callsAfterSettling = h.getRegionTree.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(h.getRegionTree.mock.calls.length).toBe(callsAfterSettling);

    expect(
      errorSpy.mock.calls.some((args) =>
        args.some((arg) => String(arg).includes("Rendered more hooks")),
      ),
    ).toBe(false);

    errorSpy.mockRestore();
  }, 20000);
});