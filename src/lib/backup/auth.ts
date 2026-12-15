import "server-only";

import { z } from "zod";
import { getSessionIdentity } from "@/lib/rbac/resolve";
import { getUserWorkspaceAccess } from "@/lib/workspace-access";

const workspaceIdSchema = z.string().trim().min(1).max(200);

export class BackupAuthorizationError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "BackupAuthorizationError";
  }
}

export async function requireWorkspaceBackupAdmin(input: unknown) {
  const workspaceId = workspaceIdSchema.parse(input);
  const identity = await getSessionIdentity();
  if (!identity) throw new BackupAuthorizationError("Authentication required", 401);

  const role = await getUserWorkspaceAccess(identity.userId, workspaceId);
  if (role !== "owner" && role !== "edit") {
    throw new BackupAuthorizationError("Workspace owner or admin access required", 403);
  }
  return { workspaceId, userId: identity.userId, role };
}
