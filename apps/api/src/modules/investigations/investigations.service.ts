import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2 } from "@nestjs/event-emitter";
import {
  hydrateInvestigationForCase,
  startInvestigationForCase,
  synchronizeSessionForCase,
} from "@detectives/case-engine";
import {
  AccusationResult,
  CaseDefinition,
  CharacterSummary,
  CreateRuntimeForkCommand,
  CreateRuntimeForkResult,
  EvidenceSummary,
  InvestigationBootstrap,
  InvestigationRuntimeAccusationReviewInterrupt,
  InvestigationRuntimeAudit,
  InvestigationRuntimePendingInterrupt,
  InvestigationRuntimePlayerChoiceInterrupt,
  InvestigationSession,
  InvestigationSessionSummary,
  PruneRuntimeForksCommand,
  PruneRuntimeForksResult,
  RequestAccusationReviewInterruptResult,
  RequestPlayerChoiceInterruptResult,
  ResumeAccusationReviewInterruptResult,
  ResumePlayerChoiceInterruptResult,
  SendMessageCommand,
  SendMessageResult,
} from "@detectives/contracts";

import { CasesService } from "../cases/cases.service";
import {
  AccusationSubmittedEvent,
  InvestigationCreatedEvent,
  MessageHandledEvent,
} from "./investigation.events";
import { InvestigationRuntimeGraphService } from "./investigation-runtime.graph";
import { InvestigationsRepository } from "./investigations.repository";
import { SessionLock } from "./session-lock";
import { SessionTokenStore } from "./session-token.store";

@Injectable()
export class InvestigationsService {
  private readonly sessions = new Map<string, InvestigationSession>();
  private readonly sessionLock = new SessionLock();

  constructor(
    private readonly casesService: CasesService,
    private readonly runtimeGraph: InvestigationRuntimeGraphService,
    private readonly configService: ConfigService,
    private readonly eventEmitter: EventEmitter2,
    private readonly investigationsRepository: InvestigationsRepository,
    private readonly sessionTokenStore: SessionTokenStore,
  ) {}

  async createInvestigation(caseId: string): Promise<InvestigationBootstrap> {
    const caseDefinition = await this.casesService.getCaseDefinition(caseId);
    const bootstrap = startInvestigationForCase(caseDefinition);
    const useDatabase = this.shouldUseDatabase();
    const storageMode = useDatabase ? "postgres" : "memory";

    if (useDatabase) {
      const persistedSession =
        await this.investigationsRepository.createSession(bootstrap.session);
      const sessionWithPersistedThreadId: InvestigationSession =
        persistedSession.runtime
          ? {
              ...persistedSession,
              runtime: {
                ...persistedSession.runtime,
                threadId: persistedSession.id,
              },
            }
          : persistedSession;
      const runtimeSession = await this.runtimeGraph.synchronize(
        caseDefinition,
        sessionWithPersistedThreadId,
      );
      const synchronizedPersistedSession =
        await this.investigationsRepository.saveSession(runtimeSession, []);
      const sessionToken = this.sessionTokenStore.generate(persistedSession.id);

      await this.investigationsRepository.setSessionToken(
        persistedSession.id,
        sessionToken,
      );

      this.eventEmitter.emit(
        "investigation.created",
        new InvestigationCreatedEvent(
          persistedSession.id,
          bootstrap.case.id,
          storageMode,
        ),
      );

      return {
        ...hydrateInvestigationForCase(caseDefinition, synchronizedPersistedSession),
        sessionToken,
      };
    }

    const runtimeSession = await this.runtimeGraph.synchronize(
      caseDefinition,
      bootstrap.session,
    );
    this.sessions.set(runtimeSession.id, runtimeSession);

    const sessionToken = this.sessionTokenStore.generate(runtimeSession.id);

    this.eventEmitter.emit(
      "investigation.created",
      new InvestigationCreatedEvent(
        runtimeSession.id,
        bootstrap.case.id,
        storageMode,
      ),
    );

    return {
      ...hydrateInvestigationForCase(caseDefinition, runtimeSession),
      sessionToken,
    };
  }

  async listSessions(caseId?: string): Promise<InvestigationSessionSummary[]> {
    if (this.shouldUseDatabase()) {
      return this.investigationsRepository.listSessions(caseId);
    }

    return Array.from(this.sessions.values())
      .filter((session) => (caseId ? session.caseId === caseId : true))
      .map((session) => summarizeSession(session))
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  async getInvestigation(sessionId: string): Promise<InvestigationBootstrap> {
    const session = await this.getSession(sessionId);
    const caseDefinition = await this.casesService.getCaseDefinition(
      session.caseId,
    );
    const synchronizedSession = await this.synchronizeSession(
      caseDefinition,
      session,
    );

    return hydrateInvestigationForCase(caseDefinition, synchronizedSession);
  }

  async getRuntimeAudit(
    sessionId: string,
    options: {
      source?: "input" | "loop" | "update" | "fork";
      step?: number;
      checkpointId?: string;
      checkpointNs?: string;
      beforeCheckpointId?: string;
      compareToCheckpointNs?: string;
      compareToCheckpointId?: string;
      limit?: number;
      includeCaseTelemetry?: boolean;
      caseHistoryLimit?: number;
    } = {},
  ): Promise<InvestigationRuntimeAudit> {
    const session = await this.getSession(sessionId);
    const caseDefinition = await this.casesService.getCaseDefinition(
      session.caseId,
    );
    const synchronizedSession = await this.synchronizeSession(
      caseDefinition,
      session,
    );
    const { includeCaseTelemetry, caseHistoryLimit, ...runtimeAuditOptions } =
      options;

    try {
      const runtimeAudit = await this.runtimeGraph.getRuntimeAudit(
        synchronizedSession,
        runtimeAuditOptions,
      );

      if (!includeCaseTelemetry) {
        return runtimeAudit;
      }

      return {
        ...runtimeAudit,
        caseTelemetry: await this.loadCaseRuntimeTelemetry(
          synchronizedSession,
          Math.max(1, Math.min(caseHistoryLimit ?? 8, 25)),
        ),
      };
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error
          ? error.message
          : "Could not inspect the requested runtime checkpoint.",
      );
    }
  }

  async createRuntimeFork(
    sessionId: string,
    command: CreateRuntimeForkCommand,
  ): Promise<CreateRuntimeForkResult> {
    return this.sessionLock.acquire(sessionId, () =>
      this.executeCreateRuntimeFork(sessionId, command),
    );
  }

  private async executeCreateRuntimeFork(
    sessionId: string,
    command: CreateRuntimeForkCommand,
  ): Promise<CreateRuntimeForkResult> {
    const session = await this.getSession(sessionId);
    const caseDefinition = await this.casesService.getCaseDefinition(
      session.caseId,
    );
    const synchronizedSession = await this.synchronizeSession(
      caseDefinition,
      session,
    );
    const runtimeForkOptions = {
      ...(command.checkpointId ? { checkpointId: command.checkpointId } : {}),
      ...(command.sourceCheckpointNs
        ? { sourceCheckpointNs: command.sourceCheckpointNs }
        : {}),
    };

    try {
      return await this.runtimeGraph.createRuntimeFork(
        synchronizedSession,
        runtimeForkOptions,
      );
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error
          ? error.message
          : "Could not create a runtime fork for this investigation.",
      );
    }
  }

  async pruneRuntimeForks(
    sessionId: string,
    command: PruneRuntimeForksCommand,
  ): Promise<PruneRuntimeForksResult> {
    return this.sessionLock.acquire(sessionId, () =>
      this.executePruneRuntimeForks(sessionId, command),
    );
  }

  private async executePruneRuntimeForks(
    sessionId: string,
    command: PruneRuntimeForksCommand,
  ): Promise<PruneRuntimeForksResult> {
    const session = await this.getSession(sessionId);
    const caseDefinition = await this.casesService.getCaseDefinition(
      session.caseId,
    );
    const synchronizedSession = await this.synchronizeSession(
      caseDefinition,
      session,
    );
    const pruneOptions = {
      ...(command.keepCheckpointNs?.length
        ? { keepCheckpointNs: command.keepCheckpointNs }
        : {}),
    };

    try {
      return await this.runtimeGraph.pruneRuntimeForks(
        synchronizedSession,
        pruneOptions,
      );
    } catch (error) {
      throw new BadRequestException(
        error instanceof Error
          ? error.message
          : "Could not prune runtime forks for this investigation.",
      );
    }
  }

  async sendMessage(
    sessionId: string,
    command: SendMessageCommand,
  ): Promise<SendMessageResult> {
    return this.sessionLock.acquire(sessionId, () =>
      this.executeSendMessage(sessionId, command),
    );
  }

  private async executeSendMessage(
    sessionId: string,
    command: SendMessageCommand,
  ): Promise<SendMessageResult> {
    const storedSession = await this.getSession(sessionId);
    const caseDefinition = await this.casesService.getCaseDefinition(
      storedSession.caseId,
    );
    const session = await this.synchronizeSession(
      caseDefinition,
      storedSession,
    );
    const pendingInterrupt = getPendingRuntimeInterrupt(session);

    ensureSessionIsNotResolved(session, "send messages");

    if (pendingInterrupt) {
      throw new BadRequestException(
        buildPendingInterruptMessage(pendingInterrupt, "sending a message"),
      );
    }

    if (!session.unlockedCharacterIds.includes(command.characterId)) {
      throw new BadRequestException(
        `Character ${command.characterId} is not unlocked for this investigation.`,
      );
    }

    if (command.clientTurnId) {
      const existingResult = this.findExistingMessageTurn(
        caseDefinition,
        session,
        command.clientTurnId,
        command.characterId,
      );

      if (existingResult) {
        return existingResult;
      }
    }

    const previousMessageCount = session.messages.length;
    const result = await this.runtimeGraph.handleMessage(
      caseDefinition,
      session,
      command,
    );
    const useDatabase = this.shouldUseDatabase();
    const storageMode = useDatabase ? "postgres" : "memory";
    const replyTrace = result.replyTrace;

    if (useDatabase) {
      const persistedSession = await this.investigationsRepository.saveSession(
        result.session,
        result.session.messages.slice(previousMessageCount),
      );

      this.eventEmitter.emit(
        "investigation.message.handled",
        new MessageHandledEvent(
          sessionId,
          session.caseId,
          command.characterId,
          persistedSession.status,
          persistedSession.messages.length,
          result.systemEvents.length,
          persistedSession.unlockedCharacterIds.length,
          persistedSession.unlockedEvidenceIds.length,
          storageMode,
          replyTrace,
        ),
      );

      return {
        ...result,
        session: persistedSession,
        ...(replyTrace ? { replyTrace } : {}),
      };
    }

    this.sessions.set(sessionId, result.session);
    this.eventEmitter.emit(
      "investigation.message.handled",
      new MessageHandledEvent(
        sessionId,
        session.caseId,
        command.characterId,
        result.session.status,
        result.session.messages.length,
        result.systemEvents.length,
        result.session.unlockedCharacterIds.length,
        result.session.unlockedEvidenceIds.length,
        storageMode,
        replyTrace,
      ),
    );

    return {
      ...result,
      ...(replyTrace ? { replyTrace } : {}),
    };
  }

  async submitAccusation(
    sessionId: string,
    suspectId: string,
    rationale: string,
  ): Promise<AccusationResult> {
    return this.sessionLock.acquire(sessionId, () =>
      this.executeSubmitAccusation(sessionId, suspectId, rationale),
    );
  }

  private async executeSubmitAccusation(
    sessionId: string,
    suspectId: string,
    rationale: string,
  ): Promise<AccusationResult> {
    if (rationale.length > 2000) {
      throw new BadRequestException("Rationale cannot exceed 2000 characters.");
    }

    const storedSession = await this.getSession(sessionId);
    const caseDefinition = await this.casesService.getCaseDefinition(
      storedSession.caseId,
    );
    const session = await this.synchronizeSession(
      caseDefinition,
      storedSession,
    );
    const pendingInterrupt = getPendingRuntimeInterrupt(session);

    ensureSessionIsNotResolved(session, "submit accusations");

    if (pendingInterrupt) {
      throw new BadRequestException(
        buildPendingInterruptMessage(
          pendingInterrupt,
          "submitting an accusation",
        ),
      );
    }

    if (!caseDefinition.suspectIds.includes(suspectId)) {
      throw new BadRequestException(
        `Character ${suspectId} is not accusable for this investigation.`,
      );
    }

    if (!session.unlockedCharacterIds.includes(suspectId)) {
      throw new BadRequestException(
        `Suspect ${suspectId} is not unlocked for this investigation.`,
      );
    }

    const previousMessageCount = session.messages.length;
    const result = await this.runtimeGraph.handleAccusation(
      caseDefinition,
      session,
      suspectId,
      rationale,
    );
    const useDatabase = this.shouldUseDatabase();
    const storageMode = useDatabase ? "postgres" : "memory";

    if (useDatabase) {
      const persistedSession = await this.investigationsRepository.saveSession(
        result.session,
        result.session.messages.slice(previousMessageCount),
        {
          suspectId,
          rationale,
          verdict: result.verdict,
          summary: result.summary,
        },
      );

      try {
        this.eventEmitter.emit(
          "investigation.accusation.submitted",
          new AccusationSubmittedEvent(
            sessionId,
            session.caseId,
            suspectId,
            result.verdict,
            persistedSession.status,
            storageMode,
          ),
        );
      } catch (err) {
        // Ignorar el error para no revertir la transacción ya guardada en BD
        console.error("Failed to emit accusation submitted event:", err);
      }

      return {
        ...result,
        session: persistedSession,
      };
    }

    this.sessions.set(sessionId, result.session);

    try {
      this.eventEmitter.emit(
        "investigation.accusation.submitted",
        new AccusationSubmittedEvent(
          sessionId,
          session.caseId,
          suspectId,
          result.verdict,
          result.session.status,
          storageMode,
        ),
      );
    } catch (err) {
      console.error(
        "Failed to emit accusation submitted event (memory mode):",
        err,
      );
    }

    return result;
  }

  async requestPlayerChoiceInterrupt(
    sessionId: string,
  ): Promise<RequestPlayerChoiceInterruptResult> {
    return this.sessionLock.acquire(sessionId, () =>
      this.executeRequestPlayerChoiceInterrupt(sessionId),
    );
  }

  private async executeRequestPlayerChoiceInterrupt(
    sessionId: string,
  ): Promise<RequestPlayerChoiceInterruptResult> {
    const storedSession = await this.getSession(sessionId);
    const caseDefinition = await this.casesService.getCaseDefinition(
      storedSession.caseId,
    );
    const session = await this.synchronizeSession(
      caseDefinition,
      storedSession,
    );
    const existingInterrupt = getPendingPlayerChoiceInterrupt(session);
    const pendingInterrupt = getPendingRuntimeInterrupt(session);

    ensureSessionIsNotResolved(session, "open runtime interrupts");

    if (existingInterrupt) {
      return {
        session,
        interrupt: existingInterrupt,
      };
    }

    if (pendingInterrupt) {
      throw new BadRequestException(
        `Runtime already has a pending ${pendingInterrupt.kind} interrupt.`,
      );
    }

    if ((session.runtime?.pendingChoices.length ?? 0) === 0) {
      throw new BadRequestException(
        "There are no runtime choices available to interrupt.",
      );
    }

    const result = await this.runtimeGraph.requestPlayerChoiceInterrupt(
      caseDefinition,
      session,
    );
    const persistedSession = await this.persistRuntimeOnlySession(
      result.session,
    );

    return {
      ...result,
      session: persistedSession,
    };
  }

  async resumePlayerChoiceInterrupt(
    sessionId: string,
    choiceId: string,
  ): Promise<ResumePlayerChoiceInterruptResult> {
    return this.sessionLock.acquire(sessionId, () =>
      this.executeResumePlayerChoiceInterrupt(sessionId, choiceId),
    );
  }

  private async executeResumePlayerChoiceInterrupt(
    sessionId: string,
    choiceId: string,
  ): Promise<ResumePlayerChoiceInterruptResult> {
    const session = await this.getSession(sessionId);

    if (!getPendingPlayerChoiceInterrupt(session)) {
      throw new BadRequestException(
        "There is no pending runtime interrupt for this investigation.",
      );
    }

    const result = await this.runtimeGraph.resumePlayerChoiceInterrupt(
      sessionId,
      choiceId,
    );
    const persistedSession = await this.persistRuntimeOnlySession(
      result.session,
    );

    return {
      ...result,
      session: persistedSession,
    };
  }

  async requestAccusationReviewInterrupt(
    sessionId: string,
  ): Promise<RequestAccusationReviewInterruptResult> {
    return this.sessionLock.acquire(sessionId, () =>
      this.executeRequestAccusationReviewInterrupt(sessionId),
    );
  }

  private async executeRequestAccusationReviewInterrupt(
    sessionId: string,
  ): Promise<RequestAccusationReviewInterruptResult> {
    const storedSession = await this.getSession(sessionId);
    const caseDefinition = await this.casesService.getCaseDefinition(
      storedSession.caseId,
    );
    const session = await this.synchronizeSession(
      caseDefinition,
      storedSession,
    );
    const existingInterrupt = getPendingAccusationReviewInterrupt(session);
    const pendingInterrupt = getPendingRuntimeInterrupt(session);

    ensureSessionIsNotResolved(session, "open runtime interrupts");

    if (existingInterrupt) {
      return {
        session,
        interrupt: existingInterrupt,
      };
    }

    if (pendingInterrupt) {
      throw new BadRequestException(
        `Runtime already has a pending ${pendingInterrupt.kind} interrupt.`,
      );
    }

    const result = await this.runtimeGraph.requestAccusationReviewInterrupt(
      caseDefinition,
      session,
    );
    const persistedSession = await this.persistRuntimeOnlySession(
      result.session,
    );

    return {
      ...result,
      session: persistedSession,
    };
  }

  async resumeAccusationReviewInterrupt(
    sessionId: string,
    suspectId: string,
    rationale: string,
  ): Promise<ResumeAccusationReviewInterruptResult> {
    return this.sessionLock.acquire(sessionId, () =>
      this.executeResumeAccusationReviewInterrupt(
        sessionId,
        suspectId,
        rationale,
      ),
    );
  }

  private async executeResumeAccusationReviewInterrupt(
    sessionId: string,
    suspectId: string,
    rationale: string,
  ): Promise<ResumeAccusationReviewInterruptResult> {
    const session = await this.getSession(sessionId);

    if (!getPendingAccusationReviewInterrupt(session)) {
      throw new BadRequestException(
        "There is no pending accusation review interrupt for this investigation.",
      );
    }

    const result = await this.runtimeGraph.resumeAccusationReviewInterrupt(
      sessionId,
      suspectId,
      rationale,
    );
    const persistedSession = await this.persistRuntimeOnlySession(
      result.session,
    );

    return {
      ...result,
      session: persistedSession,
    };
  }

  private shouldUseDatabase(): boolean {
    return (
      this.investigationsRepository.isEnabled() &&
      Boolean(this.configService.get("DATABASE_URL"))
    );
  }

  private async getSession(sessionId: string): Promise<InvestigationSession> {
    if (this.shouldUseDatabase()) {
      const session =
        await this.investigationsRepository.getSessionById(sessionId);

      if (!session) {
        throw new NotFoundException("Investigation session not found.");
      }

      return session;
    }

    const session = this.sessions.get(sessionId);

    if (!session) {
      throw new NotFoundException("Investigation session not found.");
    }

    return session;
  }

  private async synchronizeSession(
    caseDefinition: CaseDefinition,
    session: InvestigationSession,
  ): Promise<InvestigationSession> {
    const synchronized = synchronizeSessionForCase(caseDefinition, session);

    if (getPendingRuntimeInterrupt(synchronized.session)) {
      if (!synchronized.changed) {
        return synchronized.session;
      }

      return this.persistRuntimeOnlySession(
        synchronized.session,
        synchronized.newMessages,
      );
    }

    const runtimeSession = await this.runtimeGraph.synchronize(
      caseDefinition,
      synchronized.session,
    );
    const runtimeChanged =
      JSON.stringify(runtimeSession.runtime ?? null) !==
      JSON.stringify(session.runtime ?? null);

    if (!synchronized.changed && !runtimeChanged) {
      return session;
    }

    if (this.shouldUseDatabase()) {
      return this.investigationsRepository.saveSession(
        runtimeSession,
        synchronized.newMessages,
      );
    }

    this.sessions.set(session.id, runtimeSession);
    return runtimeSession;
  }

  private async persistRuntimeOnlySession(
    session: InvestigationSession,
    newMessages: InvestigationSession["messages"] = [],
  ): Promise<InvestigationSession> {
    if (this.shouldUseDatabase()) {
      return this.investigationsRepository.saveSession(session, newMessages);
    }

    this.sessions.set(session.id, session);
    return session;
  }

  private async loadCaseRuntimeTelemetry(
    session: InvestigationSession,
    historyLimit: number,
  ) {
    const caseSessions = await this.listSessions(session.caseId);
    const selectedSessions = pickCaseTelemetrySessions(
      caseSessions,
      session.id,
      historyLimit,
    );
    const telemetryEntries = await Promise.all(
      selectedSessions.map(async (summary) => ({
        summary,
        telemetry: await this.runtimeGraph.getRuntimeWorkerTelemetry(
          summary.id,
        ),
        isCurrent: summary.id === session.id,
      })),
    );

    return this.runtimeGraph.summarizeCaseRuntimeTelemetry(
      session.caseId,
      session.caseTitle,
      session.id,
      caseSessions.length,
      telemetryEntries,
    );
  }

  private findExistingMessageTurn(
    caseDefinition: CaseDefinition,
    session: InvestigationSession,
    clientTurnId: string,
    characterId: string,
  ): SendMessageResult | null {
    const existingReply = [...session.messages]
      .reverse()
      .find(
        (message) =>
          message.author === "character" &&
          message.characterId === characterId &&
          message.metadata?.clientTurnId === clientTurnId,
      );

    if (!existingReply) {
      return null;
    }

    return {
      session,
      unlockedCharacters: this.resolveCharacters(
        caseDefinition,
        existingReply.metadata?.unlockedCharacterIds ?? [],
      ),
      unlockedEvidence: this.resolveEvidence(
        caseDefinition,
        existingReply.metadata?.unlockedEvidenceIds ?? [],
      ),
      systemEvents: [...(existingReply.metadata?.systemEvents ?? [])],
      ...(existingReply.metadata?.replyTrace
        ? { replyTrace: existingReply.metadata.replyTrace }
        : {}),
    };
  }

  private resolveCharacters(
    caseDefinition: CaseDefinition,
    characterIds: string[],
  ): CharacterSummary[] {
    const characterMap = new Map(
      caseDefinition.characters.map((character) => [character.id, character]),
    );

    return characterIds
      .map((characterId) => characterMap.get(characterId))
      .filter((character): character is CharacterSummary => Boolean(character));
  }

  private resolveEvidence(
    caseDefinition: CaseDefinition,
    evidenceIds: string[],
  ): EvidenceSummary[] {
    const evidenceMap = new Map(
      caseDefinition.evidence.map((evidence) => [evidence.id, evidence]),
    );

    return evidenceIds
      .map((evidenceId) => evidenceMap.get(evidenceId))
      .filter((evidence): evidence is EvidenceSummary => Boolean(evidence));
  }
}

function getPendingRuntimeInterrupt(
  session: InvestigationSession,
): InvestigationRuntimePendingInterrupt | undefined {
  return session.runtime?.pendingInterrupt;
}

function getPendingPlayerChoiceInterrupt(
  session: InvestigationSession,
): InvestigationRuntimePlayerChoiceInterrupt | undefined {
  const pendingInterrupt = getPendingRuntimeInterrupt(session);

  return pendingInterrupt?.kind === "player_choice"
    ? pendingInterrupt
    : undefined;
}

function getPendingAccusationReviewInterrupt(
  session: InvestigationSession,
): InvestigationRuntimeAccusationReviewInterrupt | undefined {
  const pendingInterrupt = getPendingRuntimeInterrupt(session);

  return pendingInterrupt?.kind === "accusation_review"
    ? pendingInterrupt
    : undefined;
}

function buildPendingInterruptMessage(
  pendingInterrupt: InvestigationRuntimePendingInterrupt,
  operation: string,
): string {
  if (pendingInterrupt.kind === "player_choice") {
    return `Runtime is waiting for a player choice. Resume the pending interrupt before ${operation}.`;
  }

  return `Runtime is waiting for an accusation review. Resume the pending interrupt before ${operation}.`;
}

function ensureSessionIsNotResolved(
  session: InvestigationSession,
  operation: string,
): void {
  if (session.status !== "solved" && session.runtime?.phase !== "resolution") {
    return;
  }

  throw new BadRequestException(
    `Investigation ${session.id} is already resolved. You cannot ${operation} on a closed runtime.`,
  );
}

function summarizeSession(
  session: InvestigationSession,
): InvestigationSessionSummary {
  const createdAt = session.messages[0]?.createdAt ?? new Date().toISOString();
  const updatedAt = session.messages.at(-1)?.createdAt ?? createdAt;

  return {
    id: session.id,
    caseId: session.caseId,
    caseTitle: session.caseTitle,
    status: session.status,
    unlockedCharacterCount: session.unlockedCharacterIds.length,
    unlockedEvidenceCount: session.unlockedEvidenceIds.length,
    messageCount: session.messages.length,
    createdAt,
    updatedAt,
    ...(session.lastOutcome ? { lastOutcome: session.lastOutcome } : {}),
  };
}

function pickCaseTelemetrySessions(
  sessions: InvestigationSessionSummary[],
  currentSessionId: string,
  limit: number,
): InvestigationSessionSummary[] {
  if (sessions.length <= limit) {
    return sessions;
  }

  const selectedSessions = sessions.slice(0, limit);

  if (selectedSessions.some((summary) => summary.id === currentSessionId)) {
    return selectedSessions;
  }

  const currentSession = sessions.find(
    (summary) => summary.id === currentSessionId,
  );

  if (!currentSession) {
    return selectedSessions;
  }

  return [...selectedSessions.slice(0, -1), currentSession].sort(
    (left, right) => right.updatedAt.localeCompare(left.updatedAt),
  );
}
