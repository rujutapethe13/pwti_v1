import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { assertClient360View } from "@/lib/rbac/guards";

import { getClient360InitialData, clearSearchCache } from "@/features/client-360/search-service";
import { timeApi } from "@/lib/board-data-cache";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const guard = await assertClient360View("/api/client-360");
  if (!guard.ok) return NextResponse.json({ error: guard.reason, success: false }, { status: guard.status });
  return timeApi("/api/client-360/initial", async () => {
    const forceRefresh = request.nextUrl.searchParams.get("refresh") === "1";
    if (forceRefresh) clearSearchCache();
    const data = await getClient360InitialData();
    return NextResponse.json({ data, cached: !forceRefresh });
  });
}
