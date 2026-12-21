"use client";

import { usePathname } from "next/navigation";
import { UserProvider } from "@/lib/user-context";
import { MobileBottomNav } from "@/components/shared/mobile-bottom-nav";
import { MobileHeader } from "@/components/shared/mobile-header";
import { SignOutConfirmation } from "@/components/shared/use-sign-out";
import { WorkspacePanel } from "@/components/shared/workspace-panel";
import { GlobalTopBar } from "@/components/shared/global-top-bar";
import { IconRail } from "@/components/shared/icon-rail";
import { RegionTreeProvider } from "@/features/regions/region-tree-context";
import { RegionWorkspaceGate } from "@/features/regions/region-workspace-gate";
import { useWorkspace } from "@/lib/workspace-context";
import { RenderErrorBoundary } from "@/components/shared/render-error-boundary";

/**
 * The shell around every signed-in page.
 *
 * ── Two layouts, one component tree ──────────────────────────────────────────
 * From 768px up: the 72px icon rail, the workspace panel, the full top bar.
 * Below it: a compact header, the page, and a bottom navigation bar.
 *
 * The desktop chrome is hidden with breakpoints rather than swapped for a second
 * tree, so the page is mounted once and moving between the two layouts does not
 * remount it. `hidden md:contents` on the rail and the panel is what keeps that
 * cheap: at `md` and above, `display: contents` removes the wrapper from layout
 * entirely, so the rail and the panel become flex children of this element
 * exactly as they were before, with no extra node in between.
 *
 * ── The bottom bar is a sibling of the scroll area, not an overlay ───────────
 * That is what "sticky" means here without any page having to reserve space for
 * it: `main` scrolls, the bar does not, and no content is ever hidden underneath.
 *
 * ── Sign-out confirmation is mounted once ────────────────────────────────────
 * The item that triggers it can be in the top bar, the drawer or the bottom
 * sheet, so the dialog lives at the shell rather than at any of those call sites.
 *
 * ── Settings pages hide the workspace panel ──────────────────────────────────
 * On /settings and /account/settings/* routes, only the icon rail remains.
 */
/** Development-only notice: rendered below the top bar so it never overlaps it. */
function DevModeNotice() {
  if (process.env.NODE_ENV !== "development") return null;
  return (
    <div className="bg-amber-500/10 border-b border-amber-200/60 p-3 text-xs text-amber-900">
      Running in development mode ({process.env.NODE_ENV}). Production deployments should run npm run build then next start -- not next dev.
    </div>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const { activeRegionId } = useWorkspace();
  const isSettingsPage = pathname === "/settings" || pathname.startsWith("/account/settings");

  return (
    <RenderErrorBoundary>
      <UserProvider>
        <RegionTreeProvider key={activeRegionId}>
          <div className="flex h-screen overflow-hidden">
            <div className="hidden md:contents">
              <IconRail />
              {!isSettingsPage && <WorkspacePanel key={activeRegionId} />}
            </div>

            <div className="flex min-w-0 flex-1 flex-col">
              <GlobalTopBar />
              <DevModeNotice />
              <MobileHeader />
              <main className="min-h-0 min-w-0 flex-1 overflow-y-auto">
                <RegionWorkspaceGate key={activeRegionId}>{children}</RegionWorkspaceGate>
              </main>
              <MobileBottomNav />
            </div>
          </div>

          <SignOutConfirmation />
        </RegionTreeProvider>
      </UserProvider>
    </RenderErrorBoundary>
  );
}
