import { StrictMode, useSyncExternalStore } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";

interface MockWorkspace {
  id: string;
  name: string;
  color: string;
  organizationId: string;
  parentWorkspaceId: string | null;
  content: unknown[];
  agents: unknown[];
}

interface MockStoreState {
  workspaces: MockWorkspace[];
  activeWorkspaceId: string | null;
  activeWorkspace: MockWorkspace | null;
  activeRegionId: string;
  activeRegionName: string;
  recentWorkspaceIds: string[];
  hasHydrated: boolean;
  sidebarCollapsed: boolean;
}

interface MockStore {
  state: MockStoreState;
  actions: {
    switchWorkspace: (id: string) => void;
    clearActiveWorkspace: () => void;
    setActiveRegionId: (id: string) => void;
    setActiveRegion: (id: string, name?: string) => void;
    createWorkspace: (
      name: string,
      regionId: string,
      parentId: string | null,
    ) => Promise<MockWorkspace>;
    renameWorkspace: (id: string, name: string) => Promise<void>;
    deleteWorkspace: (id: string) => Promise<void>;
    updateBoardFavorite: (boardId: string, favorite: boolean) => Promise<void>;
    renameFolder: (folderId: string, name: string) => void;
    renameBoardInState: (boardId: string, name: string) => void;
    toggleSidebar: () => void;
  };
  subscribe(cb: () => void): () => void;
  get version(): number;
  set(patch: Partial<MockStoreState>): void;
}

const store = vi.hoisted((): MockStore => {
  const state: MockStoreState = {
    workspaces: [],
    activeWorkspaceId: null,
    activeWorkspace: null,
    activeRegionId: "r1",
    activeRegionName: "",
    recentWorkspaceIds: [],
    hasHydrated: true,
    sidebarCollapsed: false,
  };
  const listeners = new Set<() => void>();
  let version = 0;
  const api: MockStore = {
    state,
    subscribe(cb: () => void) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    get version() {
      return version;
    },
    set(patch: Partial<MockStoreState>) {
      Object.assign(state, patch);
      version += 1;
      listeners.forEach((listener) => listener());
    },
    actions: {
      switchWorkspace: (id: string) =>
        api.set({
          activeWorkspaceId: id,
          activeWorkspace:
            state.workspaces.find((w) => w.id === id) ?? null,
        }),
      clearActiveWorkspace: () =>
        api.set({ activeWorkspaceId: null, activeWorkspace: null }),
      setActiveRegionId: (id: string) => api.set({ activeRegionId: id }),
      setActiveRegion: (id: string, name?: string) =>
        api.set({ activeRegionId: id, activeRegionName: name ?? "" }),
      createWorkspace: async (
        name: string,
        _regionId: string,
        parentId: string | null,
      ) => {
        const workspace: MockWorkspace = {
          id: "ws3",
          name,
          color: "#000000",
          organizationId: "org",
          parentWorkspaceId: parentId,
          content: [],
          agents: [],
        };
        api.set({ workspaces: [...state.workspaces, workspace] });
        return workspace;
      },
      renameWorkspace: async () => {},
      deleteWorkspace: async () => {},
      updateBoardFavorite: async () => {},
      renameFolder: () => {},
      renameBoardInState: () => {},
      toggleSidebar: () => {},
    },
  };
  return api;
});

const treeFixture = vi.hoisted(() => ({ current: null as unknown }));

vi.mock("@/lib/workspace-context", () => ({
  useWorkspace: () => ({ ...store.state, ...store.actions }),
}));

vi.mock("@/lib/workspace-permissions", () => ({
  useWorkspacePermission: () => ({ level: "owner", loading: false, canManage: true }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/workspace",
}));

vi.mock("@/features/regions/region-actions", () => ({
  getRegionTree: async () => treeFixture.current,
  createRegion: vi.fn(),
  renameRegion: vi.fn(),
  archiveRegion: vi.fn(),
  deleteRegion: vi.fn(),
  getBoardRegionBySlug: vi.fn(async () => null),
  searchRegionItems: vi.fn(async () => []),
  moveBoardToWorkspace: vi.fn(async () => ({})),
}));

vi.mock("@/features/regions/region-move-actions", () => ({
  listMoveTargetRegions: vi.fn(async () => []),
  moveWorkspacesToRegion: vi.fn(async () => ({ roots: 0 })),
}));

vi.mock("@/features/boards/engine/actions/board-actions", () => ({
  renameBoard: vi.fn(),
  deleteBoard: vi.fn(),
}));

vi.mock("@/components/shared/add-new-menu", () => ({ AddNewMenu: () => null }));
vi.mock("@/components/shared/members-access-modal", () => ({ MembersAccessModal: () => null }));
vi.mock("@/components/shared/board-item-menu", () => ({ BoardItemMenu: () => null }));

import { RegionTreeProvider, useRegionTreeContext } from "@/features/regions/region-tree-context";
import { WorkspacePanel } from "@/components/shared/workspace-panel";

function makeWorkspace(id: string, name: string, parentWorkspaceId: string | null = null) {
  return {
    id,
    name,
    slug: id.toLowerCase(),
    organizationId: "org",
    parentWorkspaceId,
    canManage: true,
    boards: [],
    children: [],
  };
}

function makeTree() {
  return [
    {
      id: "r1",
      name: "Region One",
      status: "active",
      canManage: true,
      canCreateRegion: true,
      workspaces: [makeWorkspace("ws1", "Workspace One")],
    },
    {
      id: "r2",
      name: "Region Two",
      status: "active",
      canManage: true,
      canCreateRegion: true,
      workspaces: [makeWorkspace("ws2", "Workspace Two"), makeWorkspace("ws3", "Workspace Three")],
    },
  ];
}

function Harness() {
  const tree = useRegionTreeContext();
  return (
    <>
      <button onClick={() => tree.switchRegion("r2")}>switch-r2</button>
      <button
        onClick={() =>
          tree.openDialog({
            kind: "create-workspace",
            region: tree.regions.find((region) => region.id === "r2")!,
            parentWorkspaceId: null,
          })
        }
      >
        open-create
      </button>
      <button onClick={() => tree.confirmDialog("New WS")}>submit-create</button>
      <button onClick={() => tree.switchWorkspace("ws2")}>select-ws2</button>
      <WorkspacePanel />
    </>
  );
}

function App() {
  useSyncExternalStore(store.subscribe, () => store.version);
  return (
    <RegionTreeProvider>
      <Harness />
    </RegionTreeProvider>
  );
}

beforeEach(() => {
  window.localStorage.clear();
  const workspaces: MockWorkspace[] = [
    {
      id: "ws1",
      name: "Workspace One",
      color: "#000000",
      organizationId: "org",
      parentWorkspaceId: null,
      content: [],
      agents: [],
    },
  ];
  store.state.workspaces = workspaces;
  store.state.activeWorkspaceId = "ws1";
  store.state.activeWorkspace = workspaces[0];
  store.state.activeRegionId = "r1";
  store.state.recentWorkspaceIds = ["ws1"];
  store.state.hasHydrated = true;
  store.state.sidebarCollapsed = false;
  treeFixture.current = makeTree();
});

describe("region/workspace flow hook order", () => {
  it("survives region switch, workspace creation, and selection", async () => {
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );

    await waitFor(() => expect(screen.getByText("Region One")).toBeInTheDocument());

    await act(async () => {
      screen.getByText("switch-r2").click();
    });
    await waitFor(() => expect(screen.getByText("Region Two")).toBeInTheDocument());

    await act(async () => {
      screen.getByText("open-create").click();
    });
    await waitFor(() => expect(screen.getByText("Create new workspace")).toBeInTheDocument());

    await act(async () => {
      screen.getByText("submit-create").click();
    });
    await waitFor(() => expect(screen.queryByText("Create new workspace")).toBeNull());
    await waitFor(() => expect(screen.getByText("Workspace Three")).toBeInTheDocument());

    await act(async () => {
      screen.getByText("select-ws2").click();
    });
    await waitFor(() => expect(screen.getByText("Workspace Two")).toBeInTheDocument());
  });
});