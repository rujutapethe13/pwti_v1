export interface BackupCaptureState {
  boardId: string;
  viewId: string;
  viewType: string;
  ready: boolean;
  width: number;
  height: number;
}

export interface BackupCaptureDiagnostics {
  stage: string;
  documentLoaded: boolean;
  rootFound: boolean;
  expected: { boardId: string; viewId: string; viewType: string };
  observed: { boardId: string; viewId: string; viewType: string; ready: boolean };
  readySignalSent: boolean;
  readySignalReceived: boolean;
  readySignalIdsMatch: boolean | null;
  readySignal: { boardId: string; viewId: string; viewType: string } | null;
  width: number;
  height: number;
  iframeWidth: number;
  iframeHeight: number;
  consoleErrors: string[];
  networkErrors: string[];
}

export function formatBackupCaptureDiagnostics(diagnostics: BackupCaptureDiagnostics): string {
  return `[backup-capture-diagnostics] ${JSON.stringify(diagnostics)}`;
}

export function isBackupCaptureReady(
  state: BackupCaptureState,
  expected: { boardId: string; viewId: string; viewType: string },
): boolean {
  return state.ready
    && state.boardId === expected.boardId
    && state.viewId === expected.viewId
    && state.viewType.toLowerCase() === expected.viewType.toLowerCase()
    && state.width > 0
    && state.height > 0;
}
