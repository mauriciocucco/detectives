import { CharacterReplyTrace, InvestigationStatus } from "@detectives/contracts";

export type InvestigationStorageMode = "memory" | "postgres";

export class InvestigationCreatedEvent {
  constructor(
    public readonly sessionId: string,
    public readonly caseId: string,
    public readonly storageMode: InvestigationStorageMode,
  ) {}
}

export class MessageHandledEvent {
  constructor(
    public readonly sessionId: string,
    public readonly caseId: string,
    public readonly characterId: string,
    public readonly sessionStatus: InvestigationStatus,
    public readonly messageCount: number,
    public readonly systemEventCount: number,
    public readonly unlockedCharacterCount: number,
    public readonly unlockedEvidenceCount: number,
    public readonly storageMode: InvestigationStorageMode,
    public readonly replyTrace?: CharacterReplyTrace,
  ) {}
}

export class AccusationSubmittedEvent {
  constructor(
    public readonly sessionId: string,
    public readonly caseId: string,
    public readonly suspectId: string,
    public readonly verdict: "correct" | "partial" | "wrong",
    public readonly sessionStatus: InvestigationStatus,
    public readonly storageMode: InvestigationStorageMode,
  ) {}
}
