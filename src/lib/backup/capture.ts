"use client";

import { domToBlob } from "modern-screenshot";

export async function captureBackupView(element: HTMLElement): Promise<Blob> {
  await element.ownerDocument.fonts.ready;
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

  const blob = await domToBlob(element, {
    scale: 1,
    backgroundColor: getComputedStyle(document.documentElement).backgroundColor || "#ffffff",
  });
  if (!blob) throw new Error("View screenshot renderer returned an empty image");
  return blob;
}
