import { loadWorkspaceEnv } from "../config/workspace-env";
import { seedDatabase } from "./seed-lib";

async function main(): Promise<void> {
  loadWorkspaceEnv();

  const databaseUrl = process.env.DATABASE_URL;

  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required to seed PostgreSQL.");
  }

  await seedDatabase({
    databaseUrl,
  });
  console.log("Seed completed successfully.");
}

main().catch((error: unknown) => {
  console.error("Seed failed", error);
  process.exitCode = 1;
});
