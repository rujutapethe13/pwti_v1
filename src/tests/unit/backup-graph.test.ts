import { beforeEach, describe, expect, it, vi } from "vitest";
import { decryptRefreshToken, encryptRefreshToken } from "@/lib/backup/crypto";

const mockState = vi.hoisted(() => ({
  encryptedRefreshToken: "",
  updatePayload: null as Record<string, unknown> | null,
}));

vi.mock("@/lib/supabase/server", () => ({
  createServiceClient: async () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: {
              id: "connection-1",
              workspace_id: "workspace-1",
              refresh_token_encrypted: mockState.encryptedRefreshToken,
              status: "connected",
            },
            error: null,
          }),
        }),
      }),
      update: (payload: Record<string, unknown>) => {
        mockState.updatePayload = payload;
        return {
          eq: async () => ({ error: null }),
        };
      },
    }),
  }),
}));

import { refreshAccessToken } from "@/lib/backup/graph";

describe("OneDrive token refresh", () => {
  beforeEach(() => {
    process.env.BACKUP_ENCRYPTION_KEY = Buffer.alloc(32, 3).toString("base64");
    process.env.MS_CLIENT_ID = "test-client";
    process.env.MS_CLIENT_SECRET = "test-secret";
    process.env.MS_TENANT_ID = "common";
    mockState.encryptedRefreshToken = encryptRefreshToken("old-refresh-token");
    mockState.updatePayload = null;
  });

  it("refreshes access tokens server-side and encrypts the rotated refresh token", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      access_token: "access-token",
      refresh_token: "rotated-refresh-token",
      expires_in: 3600,
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      await expect(refreshAccessToken("workspace-1")).resolves.toBe("access-token");
      expect(fetchMock).toHaveBeenCalledOnce();
      const request = fetchMock.mock.calls[0];
      expect(String(request[0])).toContain("/common/oauth2/v2.0/token");
      const body = request[1]?.body as URLSearchParams;
      expect(body.get("refresh_token")).toBe("old-refresh-token");
      expect(mockState.updatePayload?.status).toBe("connected");
      expect(decryptRefreshToken(String(mockState.updatePayload?.refresh_token_encrypted))).toBe("rotated-refresh-token");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
