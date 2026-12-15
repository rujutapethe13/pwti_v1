import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

const mockUseTodayActivity = vi.fn();
const mockUseWorkspace = vi.fn();
const mockUseWorkspaceScope = vi.fn();
const mockUseUser = vi.fn();
const mockUseRouter = vi.fn();

vi.mock("@/features/activity/use-today-activity", () => ({
  useTodayActivity: mockUseTodayActivity,
}));
vi.mock("@/lib/workspace-context", () => ({ useWorkspace: mockUseWorkspace }));
vi.mock("@/features/workspaces/use-workspace-scope", () => ({
  useWorkspaceScope: mockUseWorkspaceScope,
}));
vi.mock("@/lib/user-context", () => ({ useUser: mockUseUser }));
vi.mock("next/navigation", () => ({ useRouter: mockUseRouter }));
vi.mock("@/components/shared/workspace-scope-select", () => ({
  WorkspaceScopeSelect: () => null,
}));

const emptyResponse = {
  today: "2026-12-11",
  scope: { type: "all" },
  dateColumns: [],
  jobs: [],
  totals: { jobs: 0, workspaces: 0, boards: 0, clients: 0 },
  byWorkspace: [],
  byBoard: [],
  byClient: [],
  busiestClient: null,
};

const columns = [
  {
    id: "col-1",
    key: "received_date",
    name: "Receive Date",
    label: "Receive Date",
    columnIds: ["col-1"],
    type: "date",
    boardCount: 1,
    detected: true,
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  mockUseTodayActivity.mockReturnValue({
    data: emptyResponse,
    loading: false,
    error: null,
    retry: vi.fn(),
    rescanColumns: vi.fn(),
    columns,
    columnsLoading: false,
    columnDiagnostics: {
      boardCount: 1,
      workspaceCount: 1,
      workspaceIds: [],
      typesSeen: [],
    },
    workspaces: [{ id: "ws-1", name: "Demo", initial: "D", isCurrent: false }],
  });
  mockUseWorkspace.mockReturnValue({ activeWorkspaceId: "all" });
  mockUseWorkspaceScope.mockReturnValue({
    scopeId: "all",
    workspaces: [],
    loading: false,
    initialized: true,
    invalidScope: false,
    setWorkspaceScope: vi.fn(),
  });
  mockUseUser.mockReturnValue({
    user: { id: "user-1" },
    settings: {},
    settingsPersisted: true,
    permissions: [],
    sessions: [],
    lastSignInAt: null,
    refresh: vi.fn(),
    applySnapshot: vi.fn(),
    patchUser: vi.fn(),
    error: null,
    loading: false,
  } as never);
  mockUseRouter.mockReturnValue({ push: vi.fn() } as never);
});

afterEach(() => {
  vi.resetAllMocks();
});

describe("TodayActivityDashboard with no matching jobs today", () => {
  it("renders zeros on every card and zero states instead of skeletons", async () => {
    const { TodayActivityDashboard } = await import("@/features/activity/today-dashboard");
    render(<TodayActivityDashboard />);

    await waitFor(() => expect(screen.getByText("Jobs today")).toBeInTheDocument());

    expect(screen.getByText("Jobs today")).toBeInTheDocument();
    expect(screen.getByText("Workspaces active")).toBeInTheDocument();
    expect(screen.getByText("Boards touched")).toBeInTheDocument();
    expect(screen.getByText("Clients active")).toBeInTheDocument();
    expect(screen.getByText("Busiest client")).toBeInTheDocument();
    expect(screen.getByText("—")).toBeInTheDocument();
    expect(screen.getByText("0 jobs")).toBeInTheDocument();
    expect(screen.getByText("By workspace")).toBeInTheDocument();
    expect(screen.getByText("By board")).toBeInTheDocument();
    expect(screen.getByText("By client")).toBeInTheDocument();
    expect(screen.getAllByText("No matching jobs today.")).toHaveLength(3);
    expect(screen.getByText(/No jobs have today in the selected date columns/)).toBeInTheDocument();
    expect(screen.queryByText(/loading/i)).toBeNull();
  });

  it("shows an inline error with Retry and zeros underneath on failure", async () => {
    mockUseTodayActivity.mockReturnValue({
      data: null,
      loading: false,
      error: "Failed to load today's activity.",
      retry: vi.fn(),
      rescanColumns: vi.fn(),
      columns,
      columnsLoading: false,
      columnDiagnostics: { boardCount: 1, workspaceCount: 1, workspaceIds: [], typesSeen: [] },
      workspaces: [],
    });

    const { TodayActivityDashboard } = await import("@/features/activity/today-dashboard");
    render(<TodayActivityDashboard />);

    await waitFor(() => expect(screen.getByText(/Failed to load today's activity/)).toBeInTheDocument());
    expect(screen.getByText(/Retry/i)).toBeInTheDocument();
    expect(screen.getByText("Jobs today")).toBeInTheDocument();
    expect(screen.getAllByText("No matching jobs today.")).toHaveLength(3);
  });
});
