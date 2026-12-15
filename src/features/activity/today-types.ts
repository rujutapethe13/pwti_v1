export interface ActivityDateColumn {
  id: string;
  key: string;
  name: string;
  label: string;
  columnIds: string[];
  type: string;
  boardCount: number;
  detected: boolean;
}

export interface ActivityColumnDiagnostic {
  boardCount: number;
  workspaceCount: number;
  workspaceIds: string[];
  typesSeen: string[];
  rawColumns?: Array<{
    boardId: string;
    boardName: string;
    id: string;
    name: string;
    type: string;
    detected: boolean;
    reason: string;
  }>;
}

export interface ActivityMatchedColumn {
  id: string;
  label: string;
}

export interface TodayActivityJob {
  id: string;
  name: string;
  clientId: string | null;
  clientName: string | null;
  workspaceId: string;
  workspaceName: string;
  boardId: string;
  boardName: string;
  boardSlug: string | null;
  status: string | null;
  matchedColumns: ActivityMatchedColumn[];
  dueAt: string | null;
}

export interface TodayActivityBreakdown {
  id: string;
  name: string;
  jobs: number;
  clientId?: string | null;
  workspaceId?: string;
  workspaceName?: string;
}

export interface TodayActivityResponse {
  today: string;
  scope: { type: "all" | "workspace"; workspaceId?: string };
  dateColumns: ActivityDateColumn[];
  jobs: TodayActivityJob[];
  totals: { jobs: number; workspaces: number; boards: number; clients: number };
  byWorkspace: TodayActivityBreakdown[];
  byBoard: TodayActivityBreakdown[];
  byClient: TodayActivityBreakdown[];
  busiestClient: { id: string; name: string; jobs: number } | null;
}
