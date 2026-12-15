import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

import { assertClient360View } from "@/lib/rbac/guards";
import { getUserWorkspaces } from "@/lib/workspace-access";
import { fetchTodayActivity } from "@/features/activity/today-service";

function generateETag(data: unknown): string {
  const str = JSON.stringify(data);
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash) + str.charCodeAt(i);
    hash |= 0;
  }
  return `W/"${hash.toString(16)}"`;
}

export async function GET(request: NextRequest) {
  const guard = await assertClient360View("/api/activity/today");
  if (!guard.ok) {
    return NextResponse.json({ error: guard.reason }, { status: guard.status });
  }

  try {
    const accessibleWorkspaces = await getUserWorkspaces();
    if (accessibleWorkspaces.length === 0) {
      return NextResponse.json(
        { error: "No accessible workspaces were found." },
        { status: 401 },
      );
    }

    const requestedWorkspaceId = request.nextUrl.searchParams.get("workspace") ?? "all";
    const workspaceMatch = accessibleWorkspaces.find(
      (workspace) => workspace.id.trim().toLowerCase() === requestedWorkspaceId.trim().toLowerCase(),
    );
    const validWorkspace = requestedWorkspaceId === "all" || !!workspaceMatch;
    const workspaceId = requestedWorkspaceId === "all"
      ? "all"
      : validWorkspace ? workspaceMatch?.id ?? "all" : "all";
    const requestedColumnIds = (request.nextUrl.searchParams.get("columns") ?? "")
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean);

    const result = await fetchTodayActivity(accessibleWorkspaces, workspaceId, requestedColumnIds);
    const etag = generateETag(result);

    // Always return a complete, valid body — even an empty result is a
    // valid shape (never 304/404/empty body for "no results").
    return NextResponse.json(result, {
      headers: {
        "Cache-Control": "private, max-age=30, stale-while-revalidate=60",
        ETag: etag,
      },
    });
  } catch (error) {
    console.error("Today's activity request failed:", error);
    return NextResponse.json(
      { error: "Failed to load today's activity." },
      { status: 500 },
    );
  }
}
