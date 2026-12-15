import "server-only";

import { deleteDriveItem, ensureDriveFolder, getDriveFolderUrl, listDriveChildren, uploadDriveFile } from "./graph";
import type { BackupFolder } from "./retention";
import type { TempBackupFile } from "./types";

export interface BackupDestination {
  ensureFolder(pathSegments: string[]): Promise<string>;
  upload(pathSegments: string[], fileName: string, content: Buffer | TempBackupFile, contentType: string): Promise<string>;
  listFolders(pathSegments: string[]): Promise<BackupFolder[]>;
  deleteItem(itemId: string): Promise<void>;
  folderUrl(pathSegments: string[]): Promise<string>;
}

export class OneDriveDestination implements BackupDestination {
  constructor(private readonly accessToken: string) {}

  ensureFolder(pathSegments: string[]): Promise<string> {
    return ensureDriveFolder(this.accessToken, pathSegments);
  }

  upload(
    pathSegments: string[],
    fileName: string,
    content: Buffer | TempBackupFile,
    contentType: string,
  ): Promise<string> {
    const parentSegments = pathSegments;
    return ensureDriveFolder(this.accessToken, parentSegments).then(() =>
      uploadDriveFile(this.accessToken, [...parentSegments, fileName], content, contentType),
    );
  }

  listFolders(pathSegments: string[]): Promise<BackupFolder[]> {
    return listDriveChildren(this.accessToken, pathSegments);
  }

  deleteItem(itemId: string): Promise<void> {
    return deleteDriveItem(this.accessToken, itemId);
  }

  folderUrl(pathSegments: string[]): Promise<string> {
    return getDriveFolderUrl(this.accessToken, pathSegments);
  }
}
