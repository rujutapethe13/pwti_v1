import { missingBackupRuntimeEnvironment } from "@/lib/backup/env";

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Warn, never throw: a missing backup-only secret (common on Preview
    // deployments, where production-scoped env vars do not apply) must not
    // take down the whole app. Backup routes fail closed per-request when
    // their configuration is incomplete.
    const missing = missingBackupRuntimeEnvironment();
    if (missing.length) {
      console.error(
        `[backup] OneDrive backups are not configured. Missing environment variables: ${missing.join(", ")}. ` +
          "The rest of the app will continue to serve; backup endpoints will error until these are set.",
      );
    }
  }
}
