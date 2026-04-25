import { readFile } from "node:fs/promises";
import path from "node:path";

import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EvidenceAsset } from "@detectives/contracts";

import { MediaStorage, MediaStoragePutInput, MediaStoragePutResult } from "./media-storage";

type CloudinaryResourceType = "image" | "raw" | "video";

type CloudinaryUploadResponse = {
  bytes?: number;
  public_id?: string;
  resource_type?: string;
  secure_url?: string;
};

type CloudinaryDestroyResponse = {
  result?: string;
};

function normalizeStorageKey(storageKey: string): string {
  const normalized = path.posix.normalize(storageKey.replace(/\\/gu, "/"));

  if (!normalized || normalized === "." || normalized.startsWith("../") || normalized.includes("/../")) {
    throw new ServiceUnavailableException(`Invalid Cloudinary storage key "${storageKey}".`);
  }

  return normalized;
}

function resolveCloudinaryResourceType(mediaType: string): CloudinaryResourceType {
  // Cloudinary serves PDF assets through the image pipeline, not raw delivery.
  if (/^image\//iu.test(mediaType) || /^application\/pdf(?:$|;)/iu.test(mediaType)) {
    return "image";
  }

  if (/^(audio|video)\//iu.test(mediaType)) {
    return "video";
  }

  return "raw";
}

function toCloudinaryPublicId(storageKey: string, resourceType: CloudinaryResourceType): string {
  const normalizedKey = normalizeStorageKey(storageKey);

  if (resourceType === "raw") {
    return normalizedKey;
  }

  const extension = path.posix.extname(normalizedKey);
  return extension ? normalizedKey.slice(0, -extension.length) : normalizedKey;
}

function buildCloudinaryStorageKey(folder: string | undefined, storageKey: string): string {
  const normalizedKey = normalizeStorageKey(storageKey);
  const normalizedFolder = folder ? normalizeStorageKey(folder) : "";

  return normalizedFolder ? `${normalizedFolder}/${normalizedKey}` : normalizedKey;
}

@Injectable()
export class CloudinaryMediaStorageService implements MediaStorage {
  readonly provider = "cloudinary";

  private readonly apiBaseUrl: string;
  private readonly apiKey: string | undefined;
  private readonly apiSecret: string | undefined;
  private readonly cloudName: string | undefined;
  private readonly folder: string | undefined;
  private readonly uploadPreset: string | undefined;

  constructor(configService: ConfigService) {
    this.apiBaseUrl = (
      configService.get<string>("CLOUDINARY_API_BASE_URL") ?? "https://api.cloudinary.com"
    ).replace(/\/+$/u, "");
    this.apiKey = configService.get<string>("CLOUDINARY_API_KEY")?.trim();
    this.apiSecret = configService.get<string>("CLOUDINARY_API_SECRET")?.trim();
    this.cloudName = configService.get<string>("CLOUDINARY_CLOUD_NAME")?.trim();
    this.folder = configService.get<string>("CLOUDINARY_FOLDER")?.trim();
    this.uploadPreset = configService.get<string>("CLOUDINARY_UPLOAD_PRESET")?.trim();
  }

  async deleteObject(asset: EvidenceAsset): Promise<void> {
    if (!this.canUseSignedRequests()) {
      return;
    }

    const resourceType = resolveCloudinaryResourceType(asset.mediaType);
    const response = await fetch(
      `${this.apiBaseUrl}/v1_1/${encodeURIComponent(this.cloudName!)}/${resourceType}/destroy`,
      {
        method: "POST",
        headers: {
          Authorization: this.buildAuthorizationHeader(),
        },
        body: this.buildDestroyBody(asset.storageKey, resourceType),
      },
    );

    if (!response.ok) {
      throw new Error(`Cloudinary destroy failed with status ${response.status}.`);
    }

    const payload = (await response.json()) as CloudinaryDestroyResponse;

    if (payload.result !== "ok" && payload.result !== "not found") {
      throw new Error(`Cloudinary destroy returned an unexpected result "${payload.result ?? "unknown"}".`);
    }
  }

  async getObjectBuffer(asset: EvidenceAsset): Promise<Buffer> {
    if (!asset.urlPath || !/^https?:\/\//iu.test(asset.urlPath)) {
      throw new Error("Cloudinary assets require an absolute delivery URL.");
    }

    const response = await fetch(asset.urlPath);

    if (!response.ok) {
      throw new Error(`Cloudinary delivery fetch failed with status ${response.status}.`);
    }

    return Buffer.from(await response.arrayBuffer());
  }

  async putObject(input: MediaStoragePutInput): Promise<MediaStoragePutResult> {
    this.assertUploadConfigured();

    const resourceType = resolveCloudinaryResourceType(input.mediaType);
    const storageKey = buildCloudinaryStorageKey(this.folder, input.storageKey);
    const publicId = toCloudinaryPublicId(storageKey, resourceType);
    const fileContents = await readFile(input.sourceFilePath);
    const body = new FormData();

    body.append("public_id", publicId);
    body.append("filename_override", input.fileName);
    body.append("overwrite", "true");
    if (this.uploadPreset) {
      body.append("upload_preset", this.uploadPreset);
    }
    body.append("file", new Blob([fileContents], { type: input.mediaType }), input.fileName);

    const response = await fetch(
      `${this.apiBaseUrl}/v1_1/${encodeURIComponent(this.cloudName!)}/${resourceType}/upload`,
      {
        method: "POST",
        ...(this.canUseSignedRequests()
          ? {
              headers: {
                Authorization: this.buildAuthorizationHeader(),
              },
            }
          : {}),
        body,
      },
    );

    if (!response.ok) {
      throw new Error(`Cloudinary upload failed with status ${response.status}.`);
    }

    const payload = (await response.json()) as CloudinaryUploadResponse;

    if (
      typeof payload.bytes !== "number" ||
      !payload.public_id ||
      typeof payload.public_id !== "string" ||
      !payload.secure_url ||
      typeof payload.secure_url !== "string"
    ) {
      throw new Error("Cloudinary upload returned an invalid payload.");
    }

    return {
      byteSize: payload.bytes,
      storageKey: payload.public_id,
      storageProvider: this.provider,
      urlPath: payload.secure_url,
    };
  }

  private assertUploadConfigured(): void {
    if (!this.cloudName || (!this.uploadPreset && !this.canUseSignedRequests())) {
      throw new ServiceUnavailableException(
        "Cloudinary storage requires CLOUDINARY_CLOUD_NAME and either CLOUDINARY_UPLOAD_PRESET or CLOUDINARY_API_KEY plus CLOUDINARY_API_SECRET.",
      );
    }
  }

  private canUseSignedRequests(): boolean {
    return Boolean(this.apiKey && this.apiSecret);
  }

  private buildAuthorizationHeader(): string {
    return `Basic ${Buffer.from(`${this.apiKey!}:${this.apiSecret!}`, "utf8").toString("base64")}`;
  }

  private buildDestroyBody(storageKey: string, resourceType: CloudinaryResourceType): URLSearchParams {
    const body = new URLSearchParams();

    body.set("public_id", toCloudinaryPublicId(storageKey, resourceType));
    body.set("invalidate", "true");

    return body;
  }
}
