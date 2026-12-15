import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

import { assertClient360View } from "@/lib/rbac/guards";
import { getUserWorkspaces } from "@/lib/workspace-access";
import { fetchActivityColumns } from "@/features/activity/today-service";

export async function GET(request: NextRequest) {
  const guard = await assertClient360View("/api/activity/columns");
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

    const bypassCache = request.nextUrl.searchParams.has("rescan");
    const scan = await fetchActivityColumns(accessibleWorkspaces, workspaceId, bypassCache);
    if (process.env.NODE_ENV !== "production") {
      console.warn("[activity-columns-diagnostics]", JSON.stringify({
        workspaceIds: scan.diagnostics.workspaceIds,
        boardCount: scan.diagnostics.boardCount,
        typesSeen: scan.diagnostics.typesSeen,
        columns: scan.diagnostics.rawColumns,
      }));
    }
    const diagnostics = {
      ...scan.diagnostics,
      rawColumns: process.env.NODE_ENV === "production"
        ? undefined
        : scan.diagnostics.rawColumns,
    };
    return NextResponse.json({ columns: scan.columns, diagnostics }, {
      headers: {
        "Cache-Control": bypassCache || scan.columns.length === 0
          ? "private, no-store"
          : "private, max-age=300, stale-while-revalidate=300",
      },
    });
  } catch (error) {
    console.error("Activity columns request failed:", error);
    return NextResponse.json(
      { error: "Failed to load date columns." },
      { status: 500 },
    );
  }
}
