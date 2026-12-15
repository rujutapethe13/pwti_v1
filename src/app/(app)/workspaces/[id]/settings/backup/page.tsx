import { notFound } from "next/navigation";
import { BackupSettings } from "@/features/backup/backup-settings";
import { getSessionIdentity } from "@/lib/rbac/resolve";
import { getUserWorkspaceAccess } from "@/lib/workspace-access";
import { createServiceClient } from "@/lib/supabase/server";

interface PageProps {
  params: Promise<{ id: string }>;
}

export const dynamic = "force-dynamic";

export default async function WorkspaceBackupSettingsPage({ params }: PageProps) {
  const { id: workspaceId } = await params;
  const identity = await getSessionIdentity();
  if (!identity) notFound();

  const role = await getUserWorkspaceAccess(identity.userId, workspaceId);
  if (role !== "owner" && role !== "edit") notFound();

  const supabase = await createServiceClient();
  const { data: workspace, error } = await supabase.from("workspaces")
    .select("id, name")
    .eq("id", workspaceId)
    .maybeSingle();
  if (error || !workspace) notFound();

  return <BackupSettings workspaceId={workspace.id} workspaceName={workspace.name} />;
}
