import { StrictMode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";

type WorkspaceControls = Record<string, unknown>;
type TreeControls = Record<string, unknown>;

const controls = vi.hoisted(() => ({
  workspace: {} as WorkspaceControls,
  tree: {} as TreeControls,
}));

vi.mock("@/lib/workspace-context", () => ({
  useWorkspace: () => controls.workspace,
}));

vi.mock("@/lib/workspace-permissions", () => ({
  useWorkspacePermission: () => ({ level: "owner", loading: false, canManage: true }),
}));

vi.mock("@/features/regions/region-tree-context", () => ({
  useRegionTreeContext: () => controls.tree,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/workspace",
}));

vi.mock("@/components/shared/members-access-modal", () => ({
  MembersAccessModal: () => null,
}));

vi.mock("@/components/shared/board-item-menu", () => ({
  BoardItemMenu: ({ onRename }: { onRename: () => void }) => (
    <button type="button" onClick={onRename}>
      board menu
    </button>
  ),
}));

vi.mock("@/components/shared/add-new-menu", () => ({
  AddNewMenu: () => null,
}));

vi.mock("@/features/boards/engine/actions/board-actions", () => ({
  renameBoard: vi.fn(),
}));

import { WorkspacePanel } from "@/components/shared/workspace-panel";

function makeWorkspace(overrides: Record<string, unknown> = {}): WorkspaceControls {
  return {
    workspaces: [],
    activeWorkspaceId: null,
    activeWorkspace: null,
    switchWorkspace: vi.fn(),
    createWorkspace: vi.fn(),
    renameWorkspace: vi.fn(),
    deleteWorkspace: vi.fn(),
    updateBoardFavorite: vi.fn(),
    renameFolder: vi.fn(),
    sidebarCollapsed: false,
    toggleSidebar: vi.fn(),
    hasHydrated: false,
    renameBoardInState: vi.fn(),
    ...overrides,
  };
}

function makeTree(overrides: Record<string, unknown> = {}): TreeControls {
  const region = {
    id: "region-default",
    name: "Default",
    status: "active",
    canManage: true,
    canCreateRegion: true,
    workspaces: [],
  };
  return {
    regions: [region],
    selectedRegion: region,
    activeRegionId: "region-default",
    activeWorkspaceId: null,
    activeWorkspaceInRegion: false,
    regionWorkspaceById: new Map<string, unknown>(),
    switchWorkspace: vi.fn(),
    switchRegion: vi.fn(),
    moveWorkspace: vi.fn(),
    otherRegions: [],
    openDialog: vi.fn(),
    closeDialog: vi.fn(),
    confirmDialog: vi.fn(),
    dialog: null,
    dialogBusy: false,
    ...overrides,
  };
}

function renderPanel() {
  return render(
    <StrictMode>
      <WorkspacePanel />
    </StrictMode>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  controls.workspace = makeWorkspace();
  controls.tree = makeTree();
});

describe("WorkspacePanel hook order", () => {
  it("renders the skeleton before hydration and the full panel after", () => {
    const { rerender } = renderPanel();
    expect(screen.getByText("Workspace")).toBeInTheDocument();

    act(() => {
      controls.workspace = makeWorkspace({ hasHydrated: true });
    });
    rerender(
      <StrictMode>
        <WorkspacePanel />
      </StrictMode>,
    );
    expect(screen.getByText("My agents")).toBeInTheDocument();
  });

  it("survives collapsing and expanding the sidebar", () => {
    const { rerender } = renderPanel();

    act(() => {
      controls.workspace = makeWorkspace({ hasHydrated: true });
    });
    rerender(
      <StrictMode>
        <WorkspacePanel />
      </StrictMode>,
    );
    expect(screen.getByText("My agents")).toBeInTheDocument();

    act(() => {
      controls.workspace = makeWorkspace({ hasHydrated: true, sidebarCollapsed: true });
    });
    rerender(
      <StrictMode>
        <WorkspacePanel />
      </StrictMode>,
    );
    expect(screen.getByRole("button", { name: "Expand workspace panel" })).toBeInTheDocument();

    act(() => {
      controls.workspace = makeWorkspace({ hasHydrated: true, sidebarCollapsed: false });
    });
    rerender(
      <StrictMode>
        <WorkspacePanel />
      </StrictMode>,
    );
    expect(screen.getByText("My agents")).toBeInTheDocument();
  });

  it("survives the active workspace id flipping between null and a real id", () => {
    const { rerender } = renderPanel();

    act(() => {
      controls.workspace = makeWorkspace({ hasHydrated: true });
    });
    rerender(
      <StrictMode>
        <WorkspacePanel />
      </StrictMode>,
    );
    expect(screen.queryByText("Board One")).toBeNull();

    const board = {
      id: "b1",
      type: "board",
      name: "Board One",
      slug: "board-one",
      isFavorite: false,
      children: [],
    };
    const workspace = {
      id: "ws-1",
      name: "Workspace One",
      color: "#f97316",
      content: [board],
      agents: [],
    };

    act(() => {
      controls.workspace = makeWorkspace({
        hasHydrated: true,
        activeWorkspaceId: "ws-1",
        activeWorkspace: workspace,
      });
      controls.tree = makeTree({
        activeWorkspaceInRegion: true,
        activeWorkspaceId: "ws-1",
        regionWorkspaceById: new Map([["ws-1", workspace]]),
      });
    });
    rerender(
      <StrictMode>
        <WorkspacePanel />
      </StrictMode>,
    );
    expect(screen.getByText("Board One")).toBeInTheDocument();

    act(() => {
      controls.workspace = makeWorkspace({ hasHydrated: true });
      controls.tree = makeTree();
    });
    rerender(
      <StrictMode>
        <WorkspacePanel />
      </StrictMode>,
    );
    expect(screen.queryByText("Board One")).toBeNull();
  });

  it("survives the region dialog opening and closing", () => {
    const { rerender } = renderPanel();

    act(() => {
      controls.workspace = makeWorkspace({ hasHydrated: true });
    });
    rerender(
      <StrictMode>
        <WorkspacePanel />
      </StrictMode>,
    );

    act(() => {
      controls.tree = makeTree({ dialog: { kind: "create-region" } });
    });
    rerender(
      <StrictMode>
        <WorkspacePanel />
      </StrictMode>,
    );
    expect(screen.getByText("Create new Region")).toBeInTheDocument();

    act(() => {
      controls.tree = makeTree({ dialog: null });
    });
    rerender(
      <StrictMode>
        <WorkspacePanel />
      </StrictMode>,
    );
    expect(screen.queryByText("Create new Region")).toBeNull();
  });
});