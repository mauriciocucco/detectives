import { Module } from "@nestjs/common";

import { CasesModule } from "../cases/cases.module";
import { CharacterReplyClient } from "./character-reply.client";
import { InvestigationsController } from "./investigations.controller";
import { InvestigationObservabilityService } from "./investigation-observability.service";
import { InvestigationRuntimeGraphService } from "./investigation-runtime.graph";
import { InvestigationsRepository } from "./investigations.repository";
import { InvestigationsService } from "./investigations.service";
import { SessionTokenGuard } from "./session-token.guard";
import { SessionTokenStore } from "./session-token.store";

@Module({
  imports: [CasesModule],
  controllers: [InvestigationsController],
  providers: [
    CharacterReplyClient,
    InvestigationObservabilityService,
    InvestigationRuntimeGraphService,
    InvestigationsService,
    InvestigationsRepository,
    SessionTokenGuard,
    SessionTokenStore,
  ],
})
export class InvestigationsModule {}
