import { Injectable, Logger } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";

import { createLogRecord } from "../common/log-record";
import {
  AccusationSubmittedEvent,
  InvestigationCreatedEvent,
  MessageHandledEvent,
} from "./investigation.events";

@Injectable()
export class InvestigationObservabilityService {
  private readonly logger = new Logger(InvestigationObservabilityService.name);

  @OnEvent("investigation.created")
  handleInvestigationCreated(event: InvestigationCreatedEvent): void {
    this.logger.log(
      createLogRecord("investigation.created", {
        caseId: event.caseId,
        sessionId: event.sessionId,
        storageMode: event.storageMode,
      }),
    );
  }

  @OnEvent("investigation.message.handled")
  handleMessageHandled(event: MessageHandledEvent): void {
    const record = createLogRecord("investigation.message.handled", {
      caseId: event.caseId,
      sessionId: event.sessionId,
      characterId: event.characterId,
      sessionStatus: event.sessionStatus,
      messageCount: event.messageCount,
      systemEventCount: event.systemEventCount,
      unlockedCharacterCount: event.unlockedCharacterCount,
      unlockedEvidenceCount: event.unlockedEvidenceCount,
      storageMode: event.storageMode,
      ...(event.replyTrace
        ? {
            replyOrigin: event.replyTrace.origin,
            replyProvider: event.replyTrace.provider,
            replyStatus: event.replyTrace.status,
            replyReason: event.replyTrace.reason,
            replyLatencyMs: event.replyTrace.latencyMs,
          }
        : {}),
    });

    if (event.replyTrace?.status === "fallback") {
      this.logger.warn(record);
      return;
    }

    this.logger.log(record);
  }

  @OnEvent("investigation.accusation.submitted")
  handleAccusationSubmitted(event: AccusationSubmittedEvent): void {
    this.logger.log(
      createLogRecord("investigation.accusation.submitted", {
        caseId: event.caseId,
        sessionId: event.sessionId,
        suspectId: event.suspectId,
        verdict: event.verdict,
        sessionStatus: event.sessionStatus,
        storageMode: event.storageMode,
      }),
    );
  }
}
