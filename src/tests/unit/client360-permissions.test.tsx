import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

// --- Mock session identity (server-resolved role source) ---
const mockIdentity = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
vi.mock("@/lib/rbac/resolve", () => ({
  getSessionIdentity: vi.fn(async () => mockIdentity.current),
}));

// Audit writes are best-effort; stub the service client.
vi.mock("@/lib/supabase/server", () => ({
  createServiceClient: vi.fn(async () => ({
    from: () => ({ insert: vi.fn(async () => ({ error: null })) }),
  })),
  createClient: vi.fn(async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } })),
}));

// --- Mock Client 360 actions used by RelationshipClient360 ---
vi.mock("@/features/client-360/actions", () => ({
  getClient360RelationshipClientsAction: vi.fn(),
  getClient360RelationshipProfileAction: vi.fn(),
  getClientAnalyticsAction: vi.fn(),
  addClient360AliasAction: vi.fn(),
  removeClient360AliasAction: vi.fn(),
  logClient360ActivityAction: vi.fn(),
}));
vi.mock("@/features/client-360/actions/payment-term-action", () => ({
  setClientPaymentTermAction: vi.fn(),
}));

const { createClient } = vi.hoisted(() => {
  const chain = { on: () => chain, subscribe: () => ({ unsubscribe: () => {} }) };
  return { createClient: () => ({ channel: () => chain, removeChannel: () => {} }) };
});
vi.mock("@/lib/supabase/client", () => ({ createClient }));
vi.mock("next/navigation", () => ({
  useRouter: vi.fn(() => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn(), back: vi.fn(), forward: vi.fn() })),
  usePathname: vi.fn(() => "/client-360"),
  useSearchParams: vi.fn(() => new URLSearchParams()),
  redirect: vi.fn(() => { throw new Error("redirect"); }),
}));

// Page-client marker: must NOT render for no-access users.
vi.mock("@/app/(app)/client-360/client-360-page-client", () => ({
  Client360PageClient: () => <div data-testid="c360-data">SECRET-DATA</div>,
}));

import {
  getClient360Permissions,
  hasClient360Permission,
  CLIENT360_VIEW,
  CLIENT360_EDIT,
} from "@/lib/rbac/permissions";
import { assertClient360View, assertClient360Edit } from "@/lib/rbac/guards";
import Client360Page from "@/app/(app)/client-360/page";
import {
  getClient360RelationshipClientsAction,
  getClient360RelationshipProfileAction,
  getClientAnalyticsAction,
} from "@/features/client-360/actions";
import { RelationshipClient360 } from "@/features/client-360/relationship-client-360";

function identity(role: string, isSuperAdmin = false) {
  return { userId: "u1", email: "u@test", emailVerified: true, isSuperAdmin, role, organizationId: "org1" };
}

describe("Client 360 role -> permission mapping", () => {
  it("admin: view+edit, staff: view only, client: none, super: both", () => {
    expect(getClient360Permissions(identity("admin"))).toEqual({ canView: true, canEdit: true });
    expect(getClient360Permissions(identity("staff"))).toEqual({ canView: true, canEdit: false });
    expect(getClient360Permissions(identity("client"))).toEqual({ canView: false, canEdit: false });
    expect(getClient360Permissions(identity("client", true))).toEqual({ canView: true, canEdit: true });
    expect(getClient360Permissions(identity("unknown-role"))).toEqual({ canView: false, canEdit: false });
    expect(getClient360Permissions(null)).toEqual({ canView: false, canEdit: false });
  });

  it("each role against each endpoint type (view=read, edit=write)", () => {
    const cases: Array<[string, boolean, boolean]> = [
      ["admin", true, true], ["staff", true, false], ["client", false, false],
    ];
    for (const [role, view, edit] of cases) {
      expect(hasClient360Permission(role, false, CLIENT360_VIEW)).toBe(view);
      expect(hasClient360Permission(role, false, CLIENT360_EDIT)).toBe(edit);
    }
  });

  it("forged client-side role does not bypass: only server identity fields count", () => {
    const forged = { role: "client", isSuperAdmin: false, forgedRole: "admin", clientRole: "admin", viewAs: "Admin" };
    expect(getClient360Permissions(forged)).toEqual({ canView: false, canEdit: false });
  });
});

describe("server guards use session identity, not client input", () => {
  beforeEach(() => { mockIdentity.current = null; });

  it("client role: read and write both 403", async () => {
    mockIdentity.current = identity("client");
    expect((await assertClient360View("/api/client-360")).ok).toBe(false);
    const w = await assertClient360Edit("/api/client-360/actions");
    expect(w.ok).toBe(false);
    if (!w.ok) expect(w.status).toBe(403);
  });

  it("staff: read allowed, write 403", async () => {
    mockIdentity.current = identity("staff");
    expect((await assertClient360View("/api/client-360")).ok).toBe(true);
    expect((await assertClient360Edit("/api/client-360/actions")).ok).toBe(false);
  });

  it("admin: read and write allowed", async () => {
    mockIdentity.current = identity("admin");
    expect((await assertClient360View("/api/client-360")).ok).toBe(true);
    expect((await assertClient360Edit("/api/client-360/actions")).ok).toBe(true);
  });

  it("unauthenticated: 401", async () => {
    mockIdentity.current = null;
    const r = await assertClient360View("/api/client-360");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.status).toBe(401);
  });
});

describe("no-access page renders with zero data", () => {
  it("client role sees the no-access message and no Client 360 data", async () => {
    mockIdentity.current = identity("client");
    render(await Client360Page());
    expect(screen.getByTestId("client360-no-access")).toBeInTheDocument();
    expect(screen.getByText(/don't have access to Client 360/i)).toBeInTheDocument();
    expect(screen.queryByTestId("c360-data")).not.toBeInTheDocument();
    expect(screen.queryByText("SECRET-DATA")).not.toBeInTheDocument();
  });
});

describe("view-only UI disables edit controls", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (getClientAnalyticsAction as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { kpis: { totalJobs: 0, inProgress: 0, done: 0, notStarted: 0, noStatus: 0, totalSkus: 0, totalImages: 0, avgTurnaroundDays: null, turnaroundUsed: 0, turnaroundExcluded: 0, shareOfStudioVolume: 0 }, statusBreakdown: [], jobTypeMix: [], jobs: [], jobsByBoard: [], skuByMonth: [], receivedVsCompletedByMonth: [], turnaroundByMonth: [], studioAvgTurnaroundDays: null, workloadByOwner: [], recentJobs: [], coverage: { withoutReceivedDate: 0, withoutUploadDate: 0 }, boardsContributing: [] },
      error: null,
    });
    (getClient360RelationshipClientsAction as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: [{ id: "c1", name: "Alpha Corp", aliases: [], jobs: 1, boardCount: 1 }],
      error: null, status: 200, jobsWithoutClient: 0,
    });
    (getClient360RelationshipProfileAction as ReturnType<typeof vi.fn>).mockResolvedValue({
      data: { id: "c1", name: "Alpha Corp", legalName: "Alpha Corp", domain: "", industry: "", hqLocation: "", timezone: "", accountOwner: { name: "", email: "", role: "" }, lifecycleStage: "Active", financials: { lifetimeValue: 0, arr: 0, revenueYtd: 0, contractStartDate: "", contractRenewalDate: "", renewalDaysLeft: 0, contractTier: "" }, kpis: { totalJobsCount: 0, activeBatchesCount: 0, avgTatDays: 0, totalSkusCount: 0, overdueInvoicesCount: 0 }, nextBestActions: [], keyContacts: [], dealsAndProjects: [], billing: { arr: 0, mrr: 0, lifetimeValue: 0, paymentTerms: "Not added", paymentTermDays: null, paymentMethod: "", billingFrequency: "", currency: "", invoices: [] }, support: { openTickets: 0, avgFirstResponseHours: 0, avgResolutionDays: 0, tickets: [] }, documents: [], notes: [], timeline: [], revenueTrend: [], recentWins: [], recentIssues: [], assignedTeam: [], tags: [], socialLinks: {}, dataSources: [], canViewBilling: false, aliases: [] },
      error: null, status: 200,
    });
  });

  it("alias input + add button disabled, View-as switcher hidden", async () => {
    const user = userEvent.setup();
    render(<RelationshipClient360 canEdit={false} />);
    await user.click(screen.getByRole("button", { name: "Select a client" }));
    await user.click(await screen.findByRole("menuitem", { name: "Alpha Corp" }));
    const aliasInput = await screen.findByPlaceholderText("Add alias...");
    await waitFor(() => expect(aliasInput).toBeDisabled());
    expect(screen.queryByText("View as:")).not.toBeInTheDocument();
  });
});
