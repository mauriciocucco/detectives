import { createHash, randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import { EvidenceAsset, EvidenceSummary } from "@detectives/contracts";

import { resolveWorkspaceRoot } from "../../config/workspace-env";
import { CasesService } from "../cases/cases.service";
import { MediaStorageRegistryService } from "./media-storage-registry.service";
import { attachEvidenceMediaUrls } from "./media-url";
import { QueuedMediaJob, MediaRepository } from "./media.repository";

type IngestEvidenceMediaInput = {
  caseId: string;
  evidenceId: string;
  fileName?: string;
  mediaType?: string;
  requestedDerivatives?: string[];
  sourceFilePath: string;
};

type ResolvedMediaContent = {
  buffer: Buffer;
  fileName: string;
  mediaType: string;
};

const MEDIA_TYPE_BY_EXTENSION: Record<string, string> = {
  ".gif": "image/gif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".json": "application/json",
  ".m4a": "audio/mp4",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".wav": "audio/wav",
  ".webp": "image/webp",
};

function ensureWithinWorkspace(absolutePath: string, workspaceRoot: string): void {
  const relativePath = path.relative(workspaceRoot, absolutePath);

  if (relativePath.startsWith("..") || path.isAbsolute(relativePath)) {
    throw new BadRequestException("sourceFilePath must stay within the workspace root.");
  }
}

function normalizeDerivativeKind(value: string): string {
  const trimmed = value.trim().toLowerCase();

  if (!trimmed) {
    throw new BadRequestException("requestedDerivatives cannot contain blank values.");
  }

  if (!/^[a-z0-9][a-z0-9._-]*$/u.test(trimmed)) {
    throw new BadRequestException(
      `requestedDerivatives contains invalid derivative "${value}". Use letters, numbers, dots, dashes, or underscores.`,
    );
  }

  return trimmed;
}

function sanitizeFileName(fileName: string): string {
  const baseName = path.basename(fileName.trim());
  const safeName = baseName.replace(/[^a-zA-Z0-9._-]+/gu, "-").replace(/-+/gu, "-");

  if (!safeName || safeName === "." || safeName === "..") {
    throw new BadRequestException("fileName must resolve to a safe file name.");
  }

  return safeName;
}

function inferMediaType(fileName: string): string {
  const extension = path.extname(fileName).toLowerCase();
  return MEDIA_TYPE_BY_EXTENSION[extension] ?? "application/octet-stream";
}

@Injectable()
export class MediaService {
  private readonly workspaceRoot = resolveWorkspaceRoot();

  constructor(
    private readonly casesService: CasesService,
    private readonly mediaRepository: MediaRepository,
    private readonly mediaStorageRegistry: MediaStorageRegistryService,
  ) {}

  async ingestEvidenceMedia(input: IngestEvidenceMediaInput): Promise<{
    evidence: EvidenceSummary;
    queuedJobs: QueuedMediaJob[];
  }> {
    if (!this.mediaRepository.isEnabled()) {
      throw new ServiceUnavailableException(
        "Media ingestion requires PostgreSQL because evidence assets must be persisted.",
      );
    }

    const resolvedSourcePath = this.resolveSourcePath(input.sourceFilePath);
    const fileName = sanitizeFileName(input.fileName ?? path.basename(resolvedSourcePath));
    const mediaType = input.mediaType?.trim() || inferMediaType(fileName);
    const requestedDerivatives = [...new Set((input.requestedDerivatives ?? []).map(normalizeDerivativeKind))];
    const storageKey = [
      "cases",
      input.caseId,
      input.evidenceId,
      `${Date.now()}-${randomUUID()}-${fileName}`,
    ].join("/");
    const checksumSha256 = await this.computeSha256(resolvedSourcePath);
    let storedAsset: EvidenceAsset | null = null;
    let persisted = false;

    try {
      const mediaStorage = this.mediaStorageRegistry.getDefaultProvider();
      const storedObject = await mediaStorage.putObject({
        fileName,
        mediaType,
        sourceFilePath: resolvedSourcePath,
        storageKey,
      });

      const uploadedAt = new Date().toISOString();
      const media = {
        status: requestedDerivatives.length > 0 ? "pending" : "ready",
        asset: {
          storageProvider: storedObject.storageProvider,
          storageKey: storedObject.storageKey,
          fileName,
          mediaType,
          byteSize: storedObject.byteSize,
          source: "ingested" as const,
          checksumSha256,
          uploadedAt,
          ...(storedObject.urlPath ? { urlPath: storedObject.urlPath } : {}),
        },
        derivatives: requestedDerivatives.map((kind) => ({
          kind,
          status: "pending",
          updatedAt: uploadedAt,
        })),
        updatedAt: uploadedAt,
      };
      storedAsset = media.asset;

      const queuedJobs = await this.mediaRepository.persistEvidenceMedia({
        caseId: input.caseId,
        evidenceId: input.evidenceId,
        media,
        requestedDerivatives,
        storageKey: storedObject.storageKey,
      });

      if (!queuedJobs) {
        throw new NotFoundException(
          `Evidence ${input.evidenceId} was not found in case ${input.caseId}.`,
        );
      }

      persisted = true;

      const caseDefinition = await this.casesService.getCaseDefinition(input.caseId);
      const evidence = caseDefinition.evidence.find((entry) => entry.id === input.evidenceId);

      if (!evidence) {
        throw new NotFoundException(
          `Evidence ${input.evidenceId} was not found in case ${input.caseId}.`,
        );
      }

      return {
        evidence,
        queuedJobs,
      };
    } catch (error) {
      if (storedAsset && !persisted) {
        await this.getStorageForAsset(storedAsset).deleteObject(storedAsset).catch(() => undefined);
      }

      throw error;
    }
  }

  async getEvidenceAsset(caseId: string, evidenceId: string): Promise<ResolvedMediaContent> {
    const evidence = await this.getEvidence(caseId, evidenceId);

    if (!evidence.media?.asset) {
      throw new NotFoundException(`Evidence ${evidenceId} does not have a stored asset.`);
    }

    return this.readStoredAsset(evidence.media.asset);
  }

  async getEvidenceDerivative(
    caseId: string,
    evidenceId: string,
    derivativeKind: string,
  ): Promise<ResolvedMediaContent> {
    const evidence = await this.getEvidence(caseId, evidenceId);
    const derivative = evidence.media?.derivatives.find((entry) => entry.kind === derivativeKind);

    if (!derivative) {
      throw new NotFoundException(
        `Derivative ${derivativeKind} was not found for evidence ${evidenceId}.`,
      );
    }

    if (derivative.status !== "ready" || !derivative.asset) {
      throw new ConflictException(
        `Derivative ${derivativeKind} is not available yet for evidence ${evidenceId}.`,
      );
    }

    return this.readStoredAsset(derivative.asset);
  }

  private async computeSha256(filePath: string): Promise<string> {
    const fileContents = await readFile(filePath);
    return createHash("sha256").update(fileContents).digest("hex");
  }

  private async getEvidence(caseId: string, evidenceId: string): Promise<EvidenceSummary> {
    const caseDefinition = await this.casesService.getCaseDefinition(caseId);
    const evidence = caseDefinition.evidence.find((entry) => entry.id === evidenceId);

    if (!evidence) {
      throw new NotFoundException(`Evidence ${evidenceId} was not found in case ${caseId}.`);
    }

    return attachEvidenceMediaUrls(caseId, evidence);
  }

  private async readStoredAsset(asset: EvidenceAsset): Promise<ResolvedMediaContent> {
    try {
      return {
        buffer: await this.getStorageForAsset(asset).getObjectBuffer(asset),
        fileName: asset.fileName,
        mediaType: asset.mediaType,
      };
    } catch {
      throw new NotFoundException(`Stored object ${asset.storageKey} was not found.`);
    }
  }

  private resolveSourcePath(sourceFilePath: string): string {
    const candidatePath = path.isAbsolute(sourceFilePath)
      ? path.resolve(sourceFilePath)
      : path.resolve(this.workspaceRoot, sourceFilePath);

    ensureWithinWorkspace(candidatePath, this.workspaceRoot);

    if (!existsSync(candidatePath)) {
      throw new BadRequestException(`sourceFilePath ${sourceFilePath} does not exist.`);
    }

    const sourceStats = statSync(candidatePath);

    if (!sourceStats.isFile()) {
      throw new BadRequestException(`sourceFilePath ${sourceFilePath} must point to a file.`);
    }

    return candidatePath;
  }

  private getStorageForAsset(asset: EvidenceAsset) {
    return this.mediaStorageRegistry.getProvider(asset.storageProvider ?? "local");
  }
}
