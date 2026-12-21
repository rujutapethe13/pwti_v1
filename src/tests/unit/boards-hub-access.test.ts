import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const { createClient, rpcResults, setAuthUser } = vi.hoisted(() => {
  const rpcResults = new Map<string, unknown>();
  let authUser: { id: string } | null = { id: "user-1" };

  const createClient = () => ({
    auth: {
      getUser: () => Promise.resolve({ data: { user: authUser }, error: null }),
    },
    rpc: (fn: string) => {
      const result = rpcResults.get(fn);
      return Promise.resolve(
        result !== null && typeof result === "object"
          ? result
          : { data: result, error: null },
      );
    },
  });

  return {
    createClient,
    rpcResults,
    setAuthUser: (user: { id: string } | null) => {
      authUser = user;
    },
  };
});

vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("next/headers", () => ({
  cookies: vi.fn(() => ({ getAll: () => [] })),
}));

const { GET } = await import("@/app/api/boards-hub/route");

function createMockRequest(url: string): NextRequest {
  const request = new Request(url, { method: "GET" });
  Object.defineProperty(request, "nextUrl", {
    value: new URL(url),
    writable: false,
    configurable: true,
  });
  return request as unknown as NextRequest;
}

beforeEach(() => {
  rpcResults.clear();
  setAuthUser({ id: "user-1" });
});

afterEach(() => {
  rpcResults.clear();
});

describe("GET /api/boards-hub", () => {
  it("only lists the workspaces and boards returned by the scoped Region RPC", async () => {
    rpcResults.set("get_my_region_tree", {
      data: [
        {
          region_id: "thane",
          region_name: "Thane",
          region_can_manage: false,
          workspace_id: "ws-member",
          workspace_name: "Member Workspace",
          workspace_can_manage: false,
          board_id: "b-open",
          board_name: "Open board",
          board_slug: "open-board",
          board_is_restricted: false,
          board_created_at: "2026-01-01T00:00:00Z",
        },
        {
          region_id: "thane",
          region_name: "Thane",
          region_can_manage: false,
          workspace_id: "ws-member",
          workspace_name: "Member Workspace",
          workspace_can_manage: false,
          board_id: null,
          board_name: null,
          board_slug: null,
          board_is_restricted: null,
          board_created_at: null,
        },
      ],
      error: null,
    });

    const response = await GET(createMockRequest("http://localhost/api/boards-hub"));
    expect(response.status).toBe(200);
    const json = await response.json();
    expect(json.map((workspace: { id: string }) => workspace.id)).toEqual(["ws-member"]);
    expect(json[0].boards).toEqual([
      expect.objectContaining({
        id: "b-open",
        name: "Open board",
        access_state: "Open",
        allowed: true,
      }),
    ]);
    expect(json[0].boards[0].records).toBeUndefined();
  });

  it("does not return restricted boards omitted by the scoped RPC", async () => {
    rpcResults.set("get_my_region_tree", {
      data: [{
        region_id: "thane",
        region_name: "Thane",
        region_can_manage: false,
        workspace_id: "ws-member",
        workspace_name: "Member Workspace",
        workspace_can_manage: false,
        board_id: null,
        board_name: null,
        board_slug: null,
        board_is_restricted: null,
        board_created_at: null,
      }],
      error: null,
    });

    const response = await GET(createMockRequest("http://localhost/api/boards-hub"));
    const json = await response.json();
    expect(json[0].boards).toEqual([]);
  });

  it("requires authentication", async () => {
    setAuthUser(null);
    const response = await GET(createMockRequest("http://localhost/api/boards-hub"));
    expect(response.status).toBe(401);
  });
});
