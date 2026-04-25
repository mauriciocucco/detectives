import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

function parseEnvValue(rawValue: string): string {
  const trimmedValue = rawValue.trim();

  if (
    (trimmedValue.startsWith("\"") && trimmedValue.endsWith("\"")) ||
    (trimmedValue.startsWith("'") && trimmedValue.endsWith("'"))
  ) {
    return trimmedValue.slice(1, -1);
  }

  return trimmedValue;
}

export function resolveWorkspaceRoot(): string {
  const candidates = [
    process.cwd(),
    path.resolve(process.cwd(), ".."),
    path.resolve(process.cwd(), "../.."),
    path.resolve(process.cwd(), "../../.."),
  ];

  for (const candidate of candidates) {
    if (existsSync(path.join(candidate, "pnpm-workspace.yaml"))) {
      return candidate;
    }
  }

  throw new Error("Unable to locate workspace root.");
}

export function resolveWorkspaceEnvFiles(): string[] {
  const workspaceRoot = resolveWorkspaceRoot();

  return [".env.test", ".env"]
    .map((fileName) => path.join(workspaceRoot, fileName))
    .filter((filePath) => existsSync(filePath));
}

export function loadWorkspaceEnv(): void {
  for (const filePath of resolveWorkspaceEnvFiles().reverse()) {
    const fileContents = readFileSync(filePath, "utf8");

    for (const line of fileContents.split(/\r?\n/u)) {
      const trimmedLine = line.trim();

      if (!trimmedLine || trimmedLine.startsWith("#")) {
        continue;
      }

      const separatorIndex = trimmedLine.indexOf("=");

      if (separatorIndex <= 0) {
        continue;
      }

      const key = trimmedLine.slice(0, separatorIndex).trim();
      const value = parseEnvValue(trimmedLine.slice(separatorIndex + 1));

      if (!key || process.env[key] !== undefined) {
        continue;
      }

      process.env[key] = value;
    }
  }
}
