import "reflect-metadata";

import { createServer } from "node:http";
import multipart from "@fastify/multipart";

const { NestFactory } = await import("@nestjs/core");
const { ValidationPipe, VersioningType } = await import("@nestjs/common");
const { FastifyAdapter } = await import("@nestjs/platform-fastify");
const { AppModule } = await import("../../dist/modules/app.module.js");
const { ApiExceptionFilter } = await import("../../dist/modules/common/api-exception.filter.js");

const ENV_KEYS = [
  "DATABASE_URL",
  "AGENT_WORKER_URL",
  "AGENT_WORKER_TIMEOUT_MS",
  "CLOUDINARY_API_BASE_URL",
  "CLOUDINARY_API_KEY",
  "CLOUDINARY_API_SECRET",
  "CLOUDINARY_CLOUD_NAME",
  "CLOUDINARY_FOLDER",
  "CLOUDINARY_UPLOAD_PRESET",
  "MEDIA_STORAGE_PROVIDER",
  "MEDIA_STORAGE_ROOT",
];

function snapshotEnv() {
  return new Map(ENV_KEYS.map((key) => [key, process.env[key]]));
}

function restoreEnv(snapshot) {
  for (const [key, value] of snapshot.entries()) {
    if (value === undefined) {
      delete process.env[key];
      continue;
    }

    process.env[key] = value;
  }
}

function applyEnv(overrides) {
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      continue;
    }

    if (value === null) {
      delete process.env[key];
      continue;
    }

    process.env[key] = value;
  }
}

export async function createTestApp(overrides = {}) {
  const snapshot = snapshotEnv();
  applyEnv(overrides);

  const app = await NestFactory.create(AppModule, new FastifyAdapter(), {
    logger: false,
  });

  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: "1",
  });
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: {
        enableImplicitConversion: true,
      },
    }),
  );
  app.useGlobalFilters(new ApiExceptionFilter());
  await app.register(multipart, {
    limits: {
      files: 1,
      fileSize: 25 * 1024 * 1024,
    },
  });

  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  return {
    app,
    async close() {
      await app.close();
      restoreEnv(snapshot);
    },
  };
}

const sessionTokensByApp = new WeakMap();

export async function requestJson(app, options) {
  const tokenStore = sessionTokensByApp.get(app) ?? new Map();
  sessionTokensByApp.set(app, tokenStore);
  const sessionId = /\/v1\/investigations\/([^/?]+)/.exec(options.url)?.[1];
  const sessionToken = sessionId ? tokenStore.get(sessionId) : null;
  const headers = {
    ...(sessionToken ? { "x-session-token": sessionToken } : {}),
    ...(options.headers ?? {}),
  };
  const response = await app.inject({
    ...options,
    headers,
  });
  const payload = response.body ? JSON.parse(response.body) : null;

  if (payload?.session?.id && payload?.sessionToken) {
    tokenStore.set(payload.session.id, payload.sessionToken);
  }

  return {
    statusCode: response.statusCode,
    payload,
  };
}

export function buildMultipartPayload({ fields = {}, file }) {
  const boundary = `----detectives-${Math.random().toString(16).slice(2)}`;
  const chunks = [];

  for (const [name, rawValue] of Object.entries(fields)) {
    const values = Array.isArray(rawValue) ? rawValue : [rawValue];

    for (const value of values) {
      chunks.push(
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
          "utf8",
        ),
      );
    }
  }

  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${file.fieldName ?? "file"}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
      "utf8",
    ),
  );
  chunks.push(Buffer.isBuffer(file.content) ? file.content : Buffer.from(file.content));
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`, "utf8"));

  return {
    body: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

export async function createMockWorker(handler) {
  const server = createServer(async (request, response) => {
    if (request.method === "POST" && request.url === "/reply") {
      const chunks = [];

      for await (const chunk of request) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }

      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const payload = await handler(body);

      response.writeHead(payload.statusCode ?? 200, {
        "Content-Type": "application/json",
      });
      response.end(JSON.stringify(payload.body));
      return;
    }

    response.writeHead(404, {
      "Content-Type": "application/json",
    });
    response.end(JSON.stringify({ message: "Not found" }));
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const address = server.address();

  if (!address || typeof address === "string") {
    throw new Error("Failed to resolve mock worker address.");
  }

  return {
    close: () =>
      new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
    url: `http://127.0.0.1:${address.port}`,
  };
}

export async function createMockCloudinary() {
  const uploads = new Map();
  const expectedAuth = `Basic ${Buffer.from("cloudinary-key:cloudinary-secret").toString("base64")}`;
  const expectedUploadPreset = "detectives-preset";

  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");

    if (request.method === "POST" && /^\/v1_1\/demo\/(image|raw|video)\/upload$/u.test(url.pathname)) {
      const chunks = [];

      for await (const chunk of request) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }

      const body = Buffer.concat(chunks);
      const boundaryMatch = /boundary=([^;]+)/iu.exec(request.headers["content-type"] ?? "");

      if (!boundaryMatch) {
        response.writeHead(400, {
          "Content-Type": "application/json",
        });
        response.end(JSON.stringify({ error: { message: "Missing boundary" } }));
        return;
      }

      const boundary = `--${boundaryMatch[1]}`;
      const parts = body.toString("latin1").split(boundary).slice(1, -1);
      const fields = {};
      let fileBuffer = Buffer.alloc(0);
      let fileName = "upload.bin";

      for (const rawPart of parts) {
        const trimmed = rawPart.replace(/^\r\n/u, "").replace(/\r\n$/u, "");
        const separatorIndex = trimmed.indexOf("\r\n\r\n");

        if (separatorIndex < 0) {
          continue;
        }

        const headerBlock = trimmed.slice(0, separatorIndex);
        const contentBlock = trimmed.slice(separatorIndex + 4);
        const nameMatch = /name="([^"]+)"/iu.exec(headerBlock);

        if (!nameMatch) {
          continue;
        }

        if (/filename=/iu.test(headerBlock)) {
          const fileNameMatch = /filename="([^"]+)"/iu.exec(headerBlock);

          if (fileNameMatch) {
            fileName = fileNameMatch[1];
          }

          fileBuffer = Buffer.from(contentBlock, "latin1");
          continue;
        }

        fields[nameMatch[1]] = contentBlock;
      }

      const resourceType = url.pathname.split("/").at(-2);
      const publicId = fields.public_id;
      const authHeader = request.headers.authorization;
      const uploadPreset = fields.upload_preset;

      if (authHeader !== expectedAuth && uploadPreset !== expectedUploadPreset) {
        response.writeHead(401, {
          "Content-Type": "application/json",
        });
        response.end(JSON.stringify({ error: { message: "Unauthorized" } }));
        return;
      }

      const secureUrl = `http://127.0.0.1:${server.address().port}/delivery/${resourceType}?publicId=${encodeURIComponent(publicId)}`;

      uploads.set(`${resourceType}:${publicId}`, {
        body: fileBuffer,
        fileName,
      });

      response.writeHead(200, {
        "Content-Type": "application/json",
      });
      response.end(
        JSON.stringify({
          bytes: fileBuffer.byteLength,
          public_id: publicId,
          resource_type: resourceType,
          secure_url: secureUrl,
        }),
      );
      return;
    }

    if (request.method === "POST" && /^\/v1_1\/demo\/(image|raw|video)\/destroy$/u.test(url.pathname)) {
      const authHeader = request.headers.authorization;

      if (authHeader !== expectedAuth) {
        response.writeHead(401, {
          "Content-Type": "application/json",
        });
        response.end(JSON.stringify({ error: { message: "Unauthorized" } }));
        return;
      }

      const chunks = [];

      for await (const chunk of request) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }

      const params = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
      const resourceType = url.pathname.split("/").at(-2);
      const publicId = params.get("public_id");

      if (publicId) {
        uploads.delete(`${resourceType}:${publicId}`);
      }

      response.writeHead(200, {
        "Content-Type": "application/json",
      });
      response.end(JSON.stringify({ result: "ok" }));
      return;
    }

    if (request.method === "GET" && /^\/delivery\/(image|raw|video)$/u.test(url.pathname)) {
      const resourceType = url.pathname.split("/").at(-1);
      const publicId = url.searchParams.get("publicId");

      if (!resourceType || !publicId) {
        response.writeHead(400, {
          "Content-Type": "application/json",
        });
        response.end(JSON.stringify({ message: "Bad request" }));
        return;
      }

      const stored = uploads.get(`${resourceType}:${publicId}`);

      if (!stored) {
        response.writeHead(404, {
          "Content-Type": "application/json",
        });
        response.end(JSON.stringify({ message: "Not found" }));
        return;
      }

      response.writeHead(200, {
        "Content-Type": "application/octet-stream",
      });
      response.end(stored.body);
      return;
    }

    response.writeHead(404, {
      "Content-Type": "application/json",
    });
    response.end(JSON.stringify({ message: "Not found" }));
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const address = server.address();

  if (!address || typeof address === "string") {
    throw new Error("Failed to resolve mock Cloudinary address.");
  }

  return {
    expectedUploadPreset,
    close: () =>
      new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
    url: `http://127.0.0.1:${address.port}`,
  };
}
