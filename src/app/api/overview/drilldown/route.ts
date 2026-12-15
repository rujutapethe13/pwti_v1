import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

import { createServiceClient } from "@/lib/supabase/server";
import { intersectBoardIds, resolveOverviewWorkspaceScope } from "@/lib/workspace-scope-server";
import { parseTimeRangeQuery } from "@/features/overview/time-range";
import { fetchOverviewDrilldown } from "@/features/overview/overview-drilldown-service";

export async function GET(request: NextRequest) {
  try {
    const workspaceScope = await resolveOverviewWorkspaceScope(request.nextUrl.searchParams.get("workspace"));
    const organizationId = workspaceScope.organizationId;
    if (!organizationId) {
      return NextResponse.json({ error: "Unable to determine organization. Please ensure you are a member of a workspace." }, { status: 401 });
    }
    const supabase = await createServiceClient();
    const range = parseTimeRangeQuery(request.nextUrl.searchParams);
    const boardsParam = request.nextUrl.searchParams.get("boards");
    const requestedBoardIds = boardsParam && boardsParam.trim().length > 0
      ? boardsParam.split(",").map((s) => s.trim()).filter(Boolean)
      : [];
    const boardIds = intersectBoardIds(requestedBoardIds, workspaceScope.boardIds);
    const result = await fetchOverviewDrilldown(supabase, {
      organizationId,
      range,
      workspaceIds: workspaceScope.workspaceIds,
      boardIds,
    });
    return NextResponse.json(result);
  } catch (err) {
    console.error("Overview drilldown error:", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Failed to load overview drilldown details" }, { status: 500 });
  }
}
