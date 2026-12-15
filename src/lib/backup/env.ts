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

const MICROSOFT_OAUTH_ENV = [
  "MS_CLIENT_ID",
  "MS_CLIENT_SECRET",
  "MS_TENANT_ID",
  "MS_REDIRECT_URI",
] as const;

const REQUIRED_BACKUP_RUNTIME_ENV = [
  "CRON_SECRET",
  "BACKUP_ENCRYPTION_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
] as const;

export function getMicrosoftOAuthEnvironment() {
  const values = {
    MS_CLIENT_ID: process.env.MS_CLIENT_ID?.trim() ?? "",
    MS_CLIENT_SECRET: process.env.MS_CLIENT_SECRET?.trim() ?? "",
    MS_TENANT_ID: process.env.MS_TENANT_ID?.trim() ?? "",
    MS_REDIRECT_URI: process.env.MS_REDIRECT_URI?.trim() ?? "",
  };
  const missing = MICROSOFT_OAUTH_ENV.filter((name) => {
    const value = values[name];
    return !value || /^(['"]).*\1$/.test(value);
  });
  return { values, missing };
}

export function missingBackupRuntimeEnvironment(): string[] {
  return REQUIRED_BACKUP_RUNTIME_ENV.filter((name) => !process.env[name]?.trim());
}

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
