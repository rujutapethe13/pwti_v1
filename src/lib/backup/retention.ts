export interface BackupFolder {
  id: string;
  name: string;
  lastModifiedDateTime?: string;
}

export function selectBackupFoldersForDeletion<T extends BackupFolder>(
  folders: T[],
  retentionCount = 14,
): T[] {
  if (!Number.isInteger(retentionCount) || retentionCount < 1) {
    throw new Error("Retention count must be a positive integer");
  }

  const newestFirst = [...folders].sort((a, b) => {
    const timeA = Date.parse(a.lastModifiedDateTime ?? "") || 0;
    const timeB = Date.parse(b.lastModifiedDateTime ?? "") || 0;
    return timeB - timeA || b.name.localeCompare(a.name);
  });
  return newestFirst.slice(retentionCount);
}
