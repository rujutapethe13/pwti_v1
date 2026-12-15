import "server-only";

const REQUIRED_BACKUP_ENV = [
  "MS_CLIENT_ID",
  "MS_CLIENT_SECRET",
  "MS_TENANT_ID",
  "MS_REDIRECT_URI",
  "CRON_SECRET",
  "BACKUP_ENCRYPTION_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
] as const;

export function missingBackupEnvironment(): string[] {
  return REQUIRED_BACKUP_ENV.filter((name) => !process.env[name]?.trim());
}

export function assertBackupEnvironment(): void {
  const missing = missingBackupEnvironment();
  if (missing.length) {
    throw new Error(
      `PowerWeave backup startup check failed. Set the following environment variables: ${missing.join(", ")}`,
    );
  }
}
