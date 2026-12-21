/**
 * Shared visual tokens for the left sidebar.
 *
 * One row height (36px), one spacing scale (4 / 8 / 12 / 16), one icon size
 * (16px) and one left alignment grid. The Workspace selector and the Region
 * selector both use `SIDEBAR_TRIGGER` so they are pixel-identical.
 */

/** Height + padding + typography shared by every selector trigger. */
export const SIDEBAR_TRIGGER =
  "flex h-9 w-full min-w-0 items-center gap-2 rounded-md px-2 text-sm transition-colors hover:bg-accent data-[state=open]:bg-accent";

/** A full-width clickable row (collapsible headings, actions). */
export const SIDEBAR_ROW =
  "flex h-9 w-full items-center gap-2 rounded-md px-2 text-sm transition-colors hover:bg-accent";

/** Current / selected row highlight. */
export const SIDEBAR_ROW_ACTIVE = "bg-accent font-medium text-accent-foreground";

/** Letter avatar in the selectors. */
export const SIDEBAR_AVATAR =
  "flex size-6 shrink-0 items-center justify-center rounded-md text-xs font-bold text-white";

/** Square "+" / icon button sitting to the right of a selector. */
export const SIDEBAR_ACTION_BUTTON =
  "flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground";

/** 16px icon. */
export const SIDEBAR_ICON = "size-4 shrink-0";

/** 1px light-grey divider between major sections only. */
export const SIDEBAR_DIVIDER = "border-border/70";

/** Hover-revealed "..." trigger on rows. */
export const SIDEBAR_MORE_BUTTON =
  "flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-accent focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100";
