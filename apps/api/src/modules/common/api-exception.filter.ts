import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from "@nestjs/common";

import { createLogRecord } from "./log-record";

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const request = context.getRequest<{ method: string; url: string }>();
    const reply = context.getResponse<{
      status: (statusCode: number) => { send: (payload: unknown) => void };
      send: (payload: unknown) => void;
    }>();

    if (exception instanceof HttpException) {
      const response = exception.getResponse();
      const message =
        typeof response === "string"
          ? response
          : Array.isArray((response as { message?: unknown }).message)
            ? (response as { message: string[] }).message.join(", ")
            : ((response as { message?: string }).message ?? exception.message);

      const logRecord = createLogRecord("api.request.failed", {
        error: exception.name,
        message,
        method: request.method,
        path: request.url,
        statusCode: exception.getStatus(),
      });

      if (exception.getStatus() >= HttpStatus.INTERNAL_SERVER_ERROR) {
        this.logger.error(logRecord);
      } else {
        this.logger.warn(logRecord);
      }

      reply.status(exception.getStatus()).send({
        error: exception.name,
        message,
        path: request.url,
        timestamp: new Date().toISOString(),
      });

      return;
    }

    this.logger.error(
      createLogRecord("api.request.failed", {
        error: "InternalServerError",
        message: "Unexpected server error.",
        method: request.method,
        path: request.url,
        statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
        ...(exception instanceof Error && exception.stack ? { stack: exception.stack } : {}),
      }),
    );

    reply.status(HttpStatus.INTERNAL_SERVER_ERROR).send({
      error: "InternalServerError",
      message: "Unexpected server error.",
      path: request.url,
      timestamp: new Date().toISOString(),
    });
  }
}
