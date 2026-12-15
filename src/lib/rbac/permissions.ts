import type { AppRole } from "./types";

/** Client 360 permissions. Single configurable mapping — edit here only. */
export type Client360Permission = "client360:view" | "client360:edit";

export const CLIENT360_VIEW: Client360Permission = "client360:view";
export const CLIENT360_EDIT: Client360Permission = "client360:edit";

/**
 * Role -> Client 360 permissions, reusing the existing AppRole model
 * (admin | staff | client, from current_role() RPC; see rbac/types.ts).
 * Assumed defaults where no prior mapping existed:
 *  - admin: view + edit (unchanged: Client 360 writes were already admin-only)
 *  - staff: view only (internal read access they already had; writes stay admin)
 *  - client: no access (external clients never had internal surfaces)
 *  - super admin (isSuperAdmin): view + edit, regardless of role
 * Unknown roles default to NO access. Edit implies view.
 */
export const ROLE_CLIENT360_PERMISSIONS: Record<AppRole, Client360Permission[]> = {
  admin: [CLIENT360_VIEW, CLIENT360_EDIT],
  staff: [CLIENT360_VIEW],
  client: [],
};

export type Client360PermissionSet = { canView: boolean; canEdit: boolean };

export function hasClient360Permission(
  role: string | null | undefined,
  isSuperAdmin: boolean,
  permission: Client360Permission,
): boolean {
  if (isSuperAdmin) return true;
  const granted = ROLE_CLIENT360_PERMISSIONS[role as AppRole] ?? [];
  if (granted.includes(permission)) return true;
  // Edit implies view even if a future mapping lists only edit.
  if (permission === CLIENT360_VIEW && granted.includes(CLIENT360_EDIT)) return true;
  return false;
}

/** Accepts ONLY a server-resolved identity — never client-supplied role data. */
export function getClient360Permissions(identity: {
  role: string | null | undefined;
  isSuperAdmin?: boolean;
} | null | undefined): Client360PermissionSet {
  if (!identity) return { canView: false, canEdit: false };
  return {
    canView: hasClient360Permission(identity.role, identity.isSuperAdmin === true, CLIENT360_VIEW),
    canEdit: hasClient360Permission(identity.role, identity.isSuperAdmin === true, CLIENT360_EDIT),
  };
}
