import "reflect-metadata";

import helmet from "@fastify/helmet";
import multipart from "@fastify/multipart";
import { Logger, ValidationPipe, VersioningType } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import {
  FastifyAdapter,
  NestFastifyApplication,
} from "@nestjs/platform-fastify";

import { AppModule } from "./modules/app.module";
import { createLogRecord } from "./modules/common/log-record";
import { ApiExceptionFilter } from "./modules/common/api-exception.filter";

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ bodyLimit: 256 * 1024 }),
  );

  await app.register(helmet, {
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
  });

  app.enableCors({
    origin: process.env.CORS_ORIGINS
      ? process.env.CORS_ORIGINS.split(",")
      : ["http://localhost:3000"],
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
  app.enableShutdownHooks();

  const port = Number(process.env.API_PORT ?? 4000);
  const host = process.env.API_HOST ?? "0.0.0.0";
  const logger = new Logger("Bootstrap");

  await app.register(multipart, {
    limits: {
      files: 1,
      fileSize: 25 * 1024 * 1024,
    },
  });
  await app.listen(port, host);
  logger.log(
    createLogRecord("api.ready", {
      host,
      port,
    }),
  );
}

bootstrap().catch((error: unknown) => {
  const logger = new Logger("Bootstrap");
  logger.error(
    createLogRecord("api.bootstrap.failed", {
      message:
        error instanceof Error ? error.message : "Unknown bootstrap error",
      ...(error instanceof Error && error.stack ? { stack: error.stack } : {}),
    }),
  );
  process.exitCode = 1;
});
