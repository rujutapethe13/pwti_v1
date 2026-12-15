import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

import { createServiceClient } from "@/lib/supabase/server";
import { intersectBoardIds, resolveOverviewWorkspaceScope } from "@/lib/workspace-scope-server";
import { parseTimeRangeQuery } from "@/features/overview/time-range";
import { fetchOverviewStatCards } from "@/features/overview/stat-cards-service";

export async function GET(request: NextRequest) {
  try {
    const workspaceScope = await resolveOverviewWorkspaceScope(request.nextUrl.searchParams.get("workspace"));
    const organizationId = workspaceScope.organizationId;
    if (!organizationId) {
      return NextResponse.json({ error: "Unable to determine organization. Please ensure you are a member of a workspace." }, { status: 401 });
    }
    const supabase = await createServiceClient();
    const range = parseTimeRangeQuery(request.nextUrl.searchParams);
    const requestedBoardIds = (request.nextUrl.searchParams.get("boards") ?? "")
      .split(",")
      .filter((id) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id));
    const boardIds = intersectBoardIds(requestedBoardIds, workspaceScope.boardIds);
    const result = await fetchOverviewStatCards(supabase, {
      organizationId,
      range,
      workspaceIds: workspaceScope.workspaceIds,
      boardIds: boardIds.length ? boardIds : [],
    });
    return NextResponse.json(result);
  } catch (err) {
    console.error("Overview stat cards error:", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Failed to load stat cards" }, { status: 500 });
  }
}
