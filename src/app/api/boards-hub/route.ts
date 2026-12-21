import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { cookies } from "next/headers";

import { createClient } from "@/lib/supabase/server";
import { timeApi } from "@/lib/board-data-cache";

interface RegionTreeRow {
  region_id: string;
  region_name: string;
  region_can_manage: boolean;
  workspace_id: string | null;
  workspace_name: string | null;
  workspace_can_manage: boolean | null;
  board_id: string | null;
  board_name: string | null;
  board_slug: string | null;
  board_is_restricted: boolean | null;
  board_created_at: string | null;
}

export async function GET(_request: NextRequest) {
  return timeApi("/api/boards-hub", async () => {
    const supabase = await createClient(await cookies());
    const { data: authData, error: authError } = await supabase.auth.getUser();

    if (authError || !authData.user) {
      return NextResponse.json(
        { success: false, error: "Authentication required", details: null },
        { status: 401 },
      );
    }

    const { data, error } = await supabase.rpc("get_my_region_tree");
    if (error) {
      console.error("[boards-hub] get_my_region_tree failed:", error.message);
      return NextResponse.json(
        { success: false, error: "Failed to fetch boards hub data", details: error.message },
        { status: 500 },
      );
    }

    const workspaces = new Map<string, {
      id: string;
      name: string;
      is_admin: boolean;
      boards: Array<{
        id: string;
        name: string;
        board_url: string;
        created_at: string;
        created_by: null;
        is_restricted: boolean;
        allowed: true;
        requested: false;
        is_admin: boolean;
        access_state: "Open" | "Member";
      }>;
    }>();

    for (const row of (data ?? []) as RegionTreeRow[]) {
      if (!row.workspace_id || !row.workspace_name) continue;

      let workspace = workspaces.get(row.workspace_id);
      if (!workspace) {
        workspace = {
          id: row.workspace_id,
          name: row.workspace_name,
          is_admin: row.workspace_can_manage === true || row.region_can_manage,
          boards: [],
        };
        workspaces.set(row.workspace_id, workspace);
      }

      if (row.board_id && row.board_name && row.board_slug &&
          !workspace.boards.some((board) => board.id === row.board_id)) {
        const restricted = row.board_is_restricted === true;
        workspace.boards.push({
          id: row.board_id,
          name: row.board_name,
          board_url: row.board_slug,
          created_at: row.board_created_at ?? "",
          created_by: null,
          is_restricted: restricted,
          allowed: true,
          requested: false,
          is_admin: workspace.is_admin,
          access_state: restricted ? "Member" : "Open",
        });
      }
    }

    return NextResponse.json([...workspaces.values()]);
  });
}
