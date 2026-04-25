import { Controller, Get } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { SkipThrottle } from "@nestjs/throttler";

@SkipThrottle()
@Controller({
  path: "health",
  version: "1",
})
export class HealthController {
  constructor(private readonly configService: ConfigService) {}

  @Get()
  getHealth(): {
    status: "ok";
    service: string;
    dependencies: {
      databaseConfigured: boolean;
      workerConfigured: boolean;
    };
  } {
    return {
      status: "ok",
      service: "detectives-api",
      dependencies: {
        databaseConfigured: Boolean(this.configService.get("DATABASE_URL")),
        workerConfigured: Boolean(this.configService.get("AGENT_WORKER_URL")),
      },
    };
  }
}
