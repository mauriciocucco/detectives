const { loadWorkspaceEnv } = await import("../../dist/config/workspace-env.js");
const { resetAndSeedDatabaseForTests } = await import("../../dist/scripts/seed-lib.js");

export async function resolveApiTestModes() {
  if (process.argv.includes("--postgres")) {
    loadWorkspaceEnv();

    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL is required for PostgreSQL API tests.");
    }

    return [
      {
        id: "postgres",
        databaseUrl: process.env.DATABASE_URL,
        expectedDependencies: {
          databaseConfigured: true,
          workerConfigured: false,
        },
      },
    ];
  }

  return [
    {
      id: "memory",
      databaseUrl: "",
      expectedDependencies: {
        databaseConfigured: false,
        workerConfigured: false,
      },
    },
  ];
}

export async function prepareApiTestMode(mode) {
  if (mode.id !== "postgres") {
    return;
  }

  await resetAndSeedDatabaseForTests(mode.databaseUrl);
}
