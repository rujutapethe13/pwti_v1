import { getSessionIdentity } from "@/lib/rbac/resolve";
import { getClient360Permissions } from "@/lib/rbac/permissions";
import { logClient360Denied } from "@/lib/rbac/guards";
import { Client360PageClient } from "./client-360-page-client";

export const dynamic = "force-dynamic";

/**
 * Server-side gate: no Client 360 data is fetched/rendered for users without
 * client360:view. Permission is resolved from the session on every request,
 * so revocation applies on the next request/API call.
 */
export default async function Client360Page() {
  const identity = await getSessionIdentity();
  const perms = getClient360Permissions(identity);
  if (!identity || !perms.canView) {
    void logClient360Denied(identity, "/client-360", "client360:view");
    return (
      <div className="mx-auto max-w-[1400px] px-4 py-6 sm:px-6 lg:px-8" data-testid="client360-no-access">
        <h1 className="text-lg font-semibold">Client 360</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          You don&apos;t have access to Client 360. Ask an admin for access.
        </p>
      </div>
    );
  }
  return <Client360PageClient canEdit={perms.canEdit} />;
}
