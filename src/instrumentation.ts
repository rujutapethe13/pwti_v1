import { assertBackupEnvironment } from "@/lib/backup/env";

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    assertBackupEnvironment();
  }
}
