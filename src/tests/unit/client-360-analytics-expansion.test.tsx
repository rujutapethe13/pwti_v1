import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getClientAnalyticsAction } from "@/features/client-360/actions";
import { Client360AnalyticsDashboard } from "@/features/client-360/client-360-analytics-dashboard";
import type { ClientAnalytics } from "@/features/client-360/types";

vi.mock("@/features/client-360/actions", () => ({
  getClientAnalyticsAction: vi.fn(),
}));

vi.mock("recharts", () => {
  const Chart = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
  return {
    Bar: Chart,
    BarChart: Chart,
    CartesianGrid: Chart,
    Cell: () => null,
    Line: Chart,
    LineChart: Chart,
    Pie: Chart,
    PieChart: Chart,
    ResponsiveContainer: Chart,
    Tooltip: () => null,
    XAxis: Chart,
    YAxis: Chart,
  };
});

const jobs: ClientAnalytics["jobs"] = Array.from({ length: 12 }, (_, index) => ({
  recordId: `job-${index + 1}`,
  boardId: index < 4 ? "hokipo-board-1" : `hokipo-board-${index - 2}`,
  boardName: index < 4 ? "Hokipo board 1" : `Hokipo board ${index - 2}`,
  boardSlug: index < 4 ? "hokipo-board-1" : `hokipo-board-${index - 2}`,
  title: index === 10 ? "August 2026" : `Hokipo job ${index + 1}`,
  client: "Hokipo",
  jobType: index < 8 || index === 10 ? "Product" : index < 11 ? "Curtain" : null,
  status: index < 10 ? "Done" : index === 10 ? "Not started" : null,
  receivedDate: index < 9 ? "2026-08-01" : index === 10 ? "2026-08-27" : null,
  uploadDate: index < 8 ? "2026-08-09" : index === 8 ? "2026-08-16" : index === 9 ? "2026-08-30" : null,
  dueDate: null,
  skuCount: index < 11 ? 21 : 27,
}));

const analytics: ClientAnalytics = {
  kpis: {
    totalJobs: 12,
    inProgress: 0,
    done: 10,
    notStarted: 1,
    noStatus: 1,
    totalSkus: 258,
    totalImages: 0,
    avgTurnaroundDays: 8.8,
    turnaroundUsed: 9,
    turnaroundExcluded: 3,
    shareOfStudioVolume: 0,
  },
  statusBreakdown: [
    { status: "Done", count: 10 },
    { status: "Not started", count: 1 },
    { status: "No status", count: 1 },
  ],
  jobTypeMix: [
    { jobType: "Product", count: 9 },
    { jobType: "Curtain", count: 2 },
    { jobType: "No value", count: 1 },
  ],
  jobs,
  jobsByBoard: [{
    boardId: "hokipo-board-1",
    boardName: "Hokipo board 1",
    volume: 4,
    sortDate: "2026-10-01",
    done: 4,
    inProgress: 0,
    notStarted: 0,
    noStatus: 1,
  }, ...Array.from({ length: 8 }, (_, index) => ({
    boardId: `hokipo-board-${index + 2}`,
    boardName: `Hokipo board ${index + 2}`,
    volume: 1,
    sortDate: "2026-08-01",
    done: index < 6 ? 1 : 0,
    inProgress: 0,
    notStarted: index === 6 ? 1 : 0,
    noStatus: index === 7 ? 1 : 0,
  }))],
  skuByMonth: [{ month: "2026-10", skus: 12 }],
  receivedVsCompletedByMonth: [{ month: "2026-10", received: 12, completed: 10 }],
  turnaroundByMonth: [{ month: "2026-08", avgDays: 8.8 }],
  studioAvgTurnaroundDays: 8.8,
  workloadByOwner: [],
  recentJobs: [],
  coverage: { withoutReceivedDate: 2, withoutUploadDate: 2 },
  boardsContributing: Array.from({ length: 9 }, (_, index) => ({
    boardId: `hokipo-board-${index + 1}`,
    boardName: `Hokipo board ${index + 1}`,
    volume: index === 0 ? 4 : 1,
  })),
};

describe("Client 360 analytics card expansions", () => {
  beforeEach(() => {
    vi.mocked(getClientAnalyticsAction).mockResolvedValue({ data: analytics, error: null });
  });

  it("expands and collapses a legend inside its own card with keyboard support", async () => {
    const user = userEvent.setup();
    render(<Client360AnalyticsDashboard clientId="hokipo" />);

    const typeCard = await screen.findByRole("region", { name: /Job type mix/ });
    const productToggle = within(typeCard).getByRole("button", { name: /Product/ });
    productToggle.focus();
    await user.keyboard("{Enter}");
    expect(productToggle).toHaveAttribute("aria-expanded", "true");
    expect(within(typeCard).getByRole("heading", { name: "Product · 9 jobs" })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(productToggle).toHaveAttribute("aria-expanded", "false");
    expect(productToggle).toHaveFocus();
    await user.keyboard(" ");
    expect(productToggle).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(document, { key: "Escape" });

    const noValueToggle = within(typeCard).getByRole("button", { name: /No value/ });
    await user.click(noValueToggle);
    expect(within(typeCard).getByRole("heading", { name: "No value · 1 job" })).toBeInTheDocument();
    expect(within(typeCard).getByText("Hokipo job 12")).toBeInTheDocument();
    expect(within(typeCard).getByRole("link", { name: /Open/ })).toHaveAttribute("href", expect.stringContaining("hokipo-board"));
  });

  it("reconciles all twelve Hokipo jobs across the KPI and status breakdown", async () => {
    render(<Client360AnalyticsDashboard clientId="hokipo" />);
    const statusCard = await screen.findByRole("region", { name: /Status breakdown/ });
    expect(analytics.jobs).toHaveLength(12);
    expect(analytics.statusBreakdown.reduce((total, item) => total + item.count, 0)).toBe(12);
    expect(within(statusCard).getByText("12")).toBeInTheDocument();
    const metric = (label: string) => {
      const toggle = screen.getByRole("button", { name: `Details ${label}` });
      return Number(toggle.parentElement?.parentElement?.children[1]?.textContent);
    };
    const statusCounts = ["Done", "In progress", "Not started", "No status"].map(metric);
    expect(statusCounts).toEqual([10, 0, 1, 1]);
    expect(statusCounts.reduce((sum, count) => sum + count, 0)).toBe(metric("Total jobs"));
  });

  it("opens each KPI's matching panel with the corresponding rows and breakdown", async () => {
    const user = userEvent.setup();
    render(<Client360AnalyticsDashboard clientId="hokipo" />);
    const panels = [
      { title: "Total jobs", badge: "12 jobs", rows: 12 },
      { title: "Done", badge: "10 jobs", rows: 10 },
      { title: "In progress", badge: "0 jobs", rows: 0 },
      { title: "Not started", badge: "1 job", rows: 1 },
      { title: "No status", badge: "1 job", rows: 1 },
      { title: "Total SKUs", badge: "258 SKUs · 12 jobs", rows: 12 },
      { title: "Boards", badge: "9 boards", rows: 9 },
      { title: "Avg turnaround", badge: "9 included · 3 excluded", rows: 12 },
    ];

    for (const expected of panels) {
      await user.click(await screen.findByRole("button", { name: `Details ${expected.title}` }));
      const panel = await screen.findByRole("region", { name: `${expected.title} details` });
      expect(within(panel).getByRole("heading", { name: expected.title })).toBeInTheDocument();
      expect(within(panel).getByText(expected.badge)).toBeInTheDocument();
      if (expected.title === "In progress") {
        expect(within(panel).getByText("No jobs in progress right now")).toBeInTheDocument();
      } else {
        expect(within(panel).getAllByRole("row")).toHaveLength(expected.rows);
      }
      if (expected.title === "Not started") {
        expect(within(panel).getByText("2026-08-27")).toBeInTheDocument();
        expect(within(panel).getByText("Not uploaded")).toBeInTheDocument();
      }
      if (expected.title === "No status") {
        expect(within(panel).getByText("Source status cell is empty")).toBeInTheDocument();
        expect(within(panel).getByRole("link", { name: /Open/ })).toHaveAttribute("href", expect.stringContaining("highlight=1"));
      }
      if (expected.title === "Total SKUs") {
        expect(within(panel).getByText("258")).toBeInTheDocument();
      }
      if (expected.title === "Avg turnaround") {
        expect(within(panel).getByText("Included in average (9)")).toBeInTheDocument();
        expect(within(panel).getByText("Excluded (3)")).toBeInTheDocument();
      }
      await user.click(within(panel).getByRole("button", { name: "Close details panel" }));
    }
  });

  it("switches the open KPI and panel together, and closes from Escape or X", async () => {
    const user = userEvent.setup();
    render(<Client360AnalyticsDashboard clientId="hokipo" />);

    await user.click(await screen.findByRole("button", { name: "Details Total jobs" }));
    expect(await screen.findByRole("region", { name: "Total jobs details" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Details Not started" }));
    expect(screen.queryByRole("region", { name: "Total jobs details" })).not.toBeInTheDocument();
    expect(await screen.findByRole("region", { name: "Not started details" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /^Hide / })).toHaveLength(1);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("region", { name: "Not started details" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Details Boards" }));
    const boardPanel = await screen.findByRole("region", { name: "Boards details" });
    await user.click(within(boardPanel).getByRole("button", { name: "Close details panel" }));
    expect(screen.queryByRole("region", { name: "Boards details" })).not.toBeInTheDocument();
  });
});
