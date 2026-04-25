import path from "node:path";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";

import { Body, BadRequestException, Controller, Get, Param, Post, Req, Res } from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";

import { resolveWorkspaceRoot } from "../../config/workspace-env";
import { IngestEvidenceMediaDto } from "./dto/ingest-evidence-media.dto";
import { MediaService } from "./media.service";

type MultipartField = {
  type: "field";
  value: unknown;
};

type MultipartFieldMap = Record<string, MultipartField | MultipartField[] | undefined>;

type MultipartRequestFile = {
  fields: MultipartFieldMap;
  filename?: string;
  mimetype: string;
  toBuffer: () => Promise<Buffer>;
};

type MultipartCapableRequest = {
  file: () => Promise<MultipartRequestFile | undefined>;
  fields: MultipartFieldMap;
  isMultipart: () => boolean;
};

function isMultipartField(value: unknown): value is MultipartField {
  return typeof value === "object" && value !== null && (value as { type?: unknown }).type === "field";
}

function readMultipartFieldValues(
  fields: MultipartFieldMap,
  ...fieldNames: string[]
): string[] {
  const values: string[] = [];

  for (const fieldName of fieldNames) {
    const entry = fields[fieldName];

    if (!entry) {
      continue;
    }

    const items = Array.isArray(entry) ? entry : [entry];

    for (const item of items) {
      if (!isMultipartField(item) || typeof item.value !== "string") {
        continue;
      }

      values.push(item.value);
    }
  }

  return values;
}

function normalizeRequestedDerivatives(values: string[]): string[] {
  const normalized: string[] = [];

  for (const value of values) {
    const trimmed = value.trim();

    if (!trimmed) {
      continue;
    }

    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;

        if (Array.isArray(parsed) && parsed.every((entry) => typeof entry === "string")) {
          normalized.push(...parsed);
          continue;
        }
      } catch {
        // Fall through to the plain-string handling below.
      }
    }

    if (trimmed.includes(",")) {
      normalized.push(...trimmed.split(",").map((entry) => entry.trim()).filter(Boolean));
      continue;
    }

    normalized.push(trimmed);
  }

  return normalized;
}

async function validateIngestBody(body: unknown): Promise<IngestEvidenceMediaDto> {
  const dto = plainToInstance(IngestEvidenceMediaDto, body);
  const errors = await validate(dto, {
    whitelist: true,
    forbidNonWhitelisted: true,
  });

  if (errors.length > 0) {
    const messages = errors
      .flatMap((error) => Object.values(error.constraints ?? {}))
      .filter((message): message is string => Boolean(message));

    throw new BadRequestException(messages.join(", ") || "Invalid media ingestion payload.");
  }

  return dto;
}

@Controller({
  path: "cases/:caseId/evidence/:evidenceId/media",
  version: "1",
})
export class MediaController {
  constructor(private readonly mediaService: MediaService) {}

  @Post()
  async ingestEvidenceMedia(
    @Param("caseId") caseId: string,
    @Param("evidenceId") evidenceId: string,
    @Req() request: MultipartCapableRequest,
    @Body() body?: Record<string, unknown>,
  ) {
    if (request.isMultipart()) {
      return this.ingestMultipartEvidenceMedia(caseId, evidenceId, request);
    }

    const validatedBody = await validateIngestBody(body ?? {});

    return this.mediaService.ingestEvidenceMedia({
      caseId,
      evidenceId,
      sourceFilePath: validatedBody.sourceFilePath,
      ...(validatedBody.fileName ? { fileName: validatedBody.fileName } : {}),
      ...(validatedBody.mediaType ? { mediaType: validatedBody.mediaType } : {}),
      ...(validatedBody.requestedDerivatives
        ? { requestedDerivatives: validatedBody.requestedDerivatives }
        : {}),
    });
  }

  @Get("asset")
  async getEvidenceAsset(
    @Param("caseId") caseId: string,
    @Param("evidenceId") evidenceId: string,
    @Res({ passthrough: true })
    reply: { header: (name: string, value: string) => unknown },
  ): Promise<Buffer> {
    const asset = await this.mediaService.getEvidenceAsset(caseId, evidenceId);

    reply.header("Content-Type", asset.mediaType);
    reply.header("Content-Disposition", `inline; filename="${asset.fileName}"`);

    return asset.buffer;
  }

  @Get("derivatives/:derivativeKind")
  async getEvidenceDerivative(
    @Param("caseId") caseId: string,
    @Param("evidenceId") evidenceId: string,
    @Param("derivativeKind") derivativeKind: string,
    @Res({ passthrough: true })
    reply: { header: (name: string, value: string) => unknown },
  ): Promise<Buffer> {
    const asset = await this.mediaService.getEvidenceDerivative(caseId, evidenceId, derivativeKind);

    reply.header("Content-Type", asset.mediaType);
    reply.header("Content-Disposition", `inline; filename="${asset.fileName}"`);

    return asset.buffer;
  }

  private async ingestMultipartEvidenceMedia(
    caseId: string,
    evidenceId: string,
    request: MultipartCapableRequest,
  ) {
    const workspaceRoot = resolveWorkspaceRoot();
    const uploadTmpDir = path.join(workspaceRoot, ".tmp-uploads");
    let tempFilePath: string | null = null;

    await mkdir(uploadTmpDir, {
      recursive: true,
    });

    const uploadedFile = await request.file();

    try {
      if (!uploadedFile) {
        throw new BadRequestException("multipart/form-data uploads must include a file.");
      }

      const fields = uploadedFile.fields as MultipartFieldMap;
      const requestedDerivatives = normalizeRequestedDerivatives(
        readMultipartFieldValues(fields, "requestedDerivatives", "requestedDerivatives[]"),
      );
      const fileName = readMultipartFieldValues(fields, "fileName")[0] ?? uploadedFile.filename ?? "upload.bin";
      tempFilePath = path.join(uploadTmpDir, `${randomUUID()}-${path.basename(fileName)}`);

      await writeFile(tempFilePath, await uploadedFile.toBuffer());

      const validatedBody = await validateIngestBody({
        sourceFilePath: tempFilePath,
        fileName,
        mediaType: readMultipartFieldValues(fields, "mediaType")[0] ?? uploadedFile.mimetype,
        ...(requestedDerivatives.length > 0 ? { requestedDerivatives } : {}),
      });

      return await this.mediaService.ingestEvidenceMedia({
        caseId,
        evidenceId,
        sourceFilePath: validatedBody.sourceFilePath,
        ...(validatedBody.fileName ? { fileName: validatedBody.fileName } : {}),
        ...(validatedBody.mediaType ? { mediaType: validatedBody.mediaType } : {}),
        ...(validatedBody.requestedDerivatives
          ? { requestedDerivatives: validatedBody.requestedDerivatives }
          : {}),
      });
    } finally {
      if (tempFilePath) {
        await rm(tempFilePath, {
          force: true,
        }).catch(() => undefined);
      }
    }
  }
}
