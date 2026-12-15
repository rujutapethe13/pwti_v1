import { NextResponse } from "next/server";

import { getUserWorkspaces } from "@/lib/workspace-access";

export async function GET() {
  try {
    const workspaces = await getUserWorkspaces();
    return NextResponse.json(
      workspaces.map((workspace) => ({
        id: workspace.id,
        name: workspace.name,
        initial: workspace.name.trim().charAt(0).toUpperCase() || "?",
        isCurrent: false,
      })),
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    console.error("Accessible workspaces request failed:", error);
    return NextResponse.json({ error: "Failed to load workspaces." }, { status: 500 });
  }
}
