export function sanitizeBackupName(input: string, fallback = "untitled"): string {
  const sanitized = input
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N} ._-]+/gu, "")
    .replace(/\s+/g, " ")
    .replace(/^[ .]+|[ .]+$/g, "")
    .slice(0, 100)
    .trim();

  return sanitized && sanitized !== "." && sanitized !== ".." ? sanitized : fallback;
}
