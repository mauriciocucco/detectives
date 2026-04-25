import { copyFile, mkdir, readFile, rm, stat } from "node:fs/promises";
import path from "node:path";

import { Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EvidenceAsset } from "@detectives/contracts";

import { resolveWorkspaceRoot } from "../../config/workspace-env";
import { MediaStorage, MediaStoragePutInput, MediaStoragePutResult } from "./media-storage";

function normalizeStorageKey(storageKey: string): string {
  const normalized = path.posix.normalize(storageKey.replace(/\\/gu, "/"));

  if (
    !normalized ||
    normalized === "." ||
    path.posix.isAbsolute(normalized) ||
    normalized.startsWith("../") ||
    normalized.includes("/../")
  ) {
    throw new Error(`Invalid storage key "${storageKey}".`);
  }

  return normalized;
}

@Injectable()
export class LocalMediaStorageService implements MediaStorage {
  readonly provider = "local";
  private readonly storageRoot: string;

  constructor(configService: ConfigService) {
    this.storageRoot =
      configService.get<string>("MEDIA_STORAGE_ROOT") ??
      path.join(resolveWorkspaceRoot(), ".data", "media");
  }

  async deleteObject(asset: EvidenceAsset): Promise<void> {
    await rm(this.resolveStoragePath(asset.storageKey), {
      force: true,
    });
  }

  async getObjectBuffer(asset: EvidenceAsset): Promise<Buffer> {
    return readFile(this.resolveStoragePath(asset.storageKey));
  }

  async putObject(input: MediaStoragePutInput): Promise<MediaStoragePutResult> {
    const targetPath = this.resolveStoragePath(input.storageKey);

    await mkdir(path.dirname(targetPath), {
      recursive: true,
    });
    await copyFile(input.sourceFilePath, targetPath);

    const copiedStats = await stat(targetPath);

    return {
      storageKey: normalizeStorageKey(input.storageKey),
      storageProvider: this.provider,
      byteSize: copiedStats.size,
    };
  }

  private resolveStoragePath(storageKey: string): string {
    const normalizedKey = normalizeStorageKey(storageKey);
    const absolutePath = path.join(this.storageRoot, ...normalizedKey.split("/"));
    const relativePath = path.relative(this.storageRoot, absolutePath);

    if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
      throw new Error(`Storage key "${storageKey}" escapes the configured media root.`);
    }

    return absolutePath;
  }
}
