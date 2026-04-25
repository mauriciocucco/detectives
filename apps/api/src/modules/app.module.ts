import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ConfigModule } from "@nestjs/config";
import { EventEmitterModule } from "@nestjs/event-emitter";
import { ThrottlerGuard, ThrottlerModule } from "@nestjs/throttler";

import { CasesModule } from "./cases/cases.module";
import { resolveWorkspaceEnvFiles } from "../config/workspace-env";
import { DatabaseModule } from "./database/database.module";
import { HealthModule } from "./health/health.module";
import { InvestigationsModule } from "./investigations/investigations.module";
import { MediaModule } from "./media/media.module";

const envFilePath = resolveWorkspaceEnvFiles();

@Module({
  imports: [
    ConfigModule.forRoot({
      ...(envFilePath.length > 0 ? { envFilePath } : {}),
      isGlobal: true,
    }),
    EventEmitterModule.forRoot(),
    ThrottlerModule.forRoot([
      {
        ttl: 60_000,
        limit: 60,
      },
    ]),
    DatabaseModule,
    HealthModule,
    CasesModule,
    InvestigationsModule,
    MediaModule,
  ],
  providers: [
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule {}
