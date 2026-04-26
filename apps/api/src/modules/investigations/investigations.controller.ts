import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import {
  AccusationResult,
  CreateRuntimeForkResult,
  InvestigationBootstrap,
  InvestigationRuntimeAudit,
  InvestigationSessionSummary,
  PruneRuntimeForksResult,
  RequestAccusationReviewInterruptResult,
  RequestPlayerChoiceInterruptResult,
  ResumeAccusationReviewInterruptResult,
  ResumePlayerChoiceInterruptResult,
  SendMessageResult,
} from "@detectives/contracts";

import { CreateInvestigationDto } from "./dto/create-investigation.dto";
import { CreateRuntimeForkDto } from "./dto/create-runtime-fork.dto";
import { GetRuntimeAuditDto } from "./dto/get-runtime-audit.dto";
import { PruneRuntimeForksDto } from "./dto/prune-runtime-forks.dto";
import { ResumeAccusationReviewInterruptDto } from "./dto/resume-accusation-review-interrupt.dto";
import { ResumePlayerChoiceInterruptDto } from "./dto/resume-player-choice-interrupt.dto";
import { SendMessageDto } from "./dto/send-message.dto";
import { SubmitAccusationDto } from "./dto/submit-accusation.dto";
import { InvestigationsService } from "./investigations.service";
import { SessionTokenGuard } from "./session-token.guard";

@Controller({
  path: "investigations",
  version: "1",
})
@UseGuards(SessionTokenGuard)
export class InvestigationsController {
  constructor(private readonly investigationsService: InvestigationsService) {}

  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get()
  listInvestigations(
    @Query("caseId") _caseId?: string,
  ): Promise<InvestigationSessionSummary[]> {
    throw new ForbiddenException(
      "Investigation listing is not public. Reopen a known session with its session token.",
    );
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post()
  createInvestigation(
    @Body() dto: CreateInvestigationDto,
  ): Promise<InvestigationBootstrap> {
    return this.investigationsService.createInvestigation(dto.caseId);
  }

  @Get(":sessionId")
  getInvestigation(
    @Param("sessionId") sessionId: string,
  ): Promise<InvestigationBootstrap> {
    return this.investigationsService.getInvestigation(sessionId);
  }

  @Get(":sessionId/runtime")
  getRuntimeAudit(
    @Param("sessionId") sessionId: string,
    @Query() query: GetRuntimeAuditDto,
  ): Promise<InvestigationRuntimeAudit> {
    return this.investigationsService.getRuntimeAudit(sessionId, query);
  }

  @Post(":sessionId/runtime/forks")
  createRuntimeFork(
    @Param("sessionId") sessionId: string,
    @Body() dto: CreateRuntimeForkDto,
  ): Promise<CreateRuntimeForkResult> {
    return this.investigationsService.createRuntimeFork(sessionId, dto);
  }

  @Post(":sessionId/runtime/forks/prune")
  pruneRuntimeForks(
    @Param("sessionId") sessionId: string,
    @Body() dto: PruneRuntimeForksDto,
  ): Promise<PruneRuntimeForksResult> {
    return this.investigationsService.pruneRuntimeForks(sessionId, dto);
  }

  @Throttle({ default: { limit: 12, ttl: 60_000 } })
  @Post(":sessionId/messages")
  sendMessage(
    @Param("sessionId") sessionId: string,
    @Body() dto: SendMessageDto,
  ): Promise<SendMessageResult> {
    return this.investigationsService.sendMessage(sessionId, dto);
  }

  @Post(":sessionId/interrupts/player-choice")
  requestPlayerChoiceInterrupt(
    @Param("sessionId") sessionId: string,
  ): Promise<RequestPlayerChoiceInterruptResult> {
    return this.investigationsService.requestPlayerChoiceInterrupt(sessionId);
  }

  @Post(":sessionId/interrupts/accusation-review")
  requestAccusationReviewInterrupt(
    @Param("sessionId") sessionId: string,
  ): Promise<RequestAccusationReviewInterruptResult> {
    return this.investigationsService.requestAccusationReviewInterrupt(
      sessionId,
    );
  }

  @Post(":sessionId/interrupts/player-choice/resume")
  resumePlayerChoiceInterrupt(
    @Param("sessionId") sessionId: string,
    @Body() dto: ResumePlayerChoiceInterruptDto,
  ): Promise<ResumePlayerChoiceInterruptResult> {
    return this.investigationsService.resumePlayerChoiceInterrupt(
      sessionId,
      dto.choiceId,
    );
  }

  @Post(":sessionId/interrupts/accusation-review/resume")
  resumeAccusationReviewInterrupt(
    @Param("sessionId") sessionId: string,
    @Body() dto: ResumeAccusationReviewInterruptDto,
  ): Promise<ResumeAccusationReviewInterruptResult> {
    return this.investigationsService.resumeAccusationReviewInterrupt(
      sessionId,
      dto.suspectId,
      dto.rationale,
    );
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post(":sessionId/accusations")
  submitAccusation(
    @Param("sessionId") sessionId: string,
    @Body() dto: SubmitAccusationDto,
  ): Promise<AccusationResult> {
    return this.investigationsService.submitAccusation(
      sessionId,
      dto.suspectId,
      dto.rationale,
    );
  }
}
