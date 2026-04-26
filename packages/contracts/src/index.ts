export type AuthorRole = "player" | "character" | "system";
export type EvidenceKind = "document" | "image" | "audio" | "video";
export type InvestigationStatus = "active" | "partial" | "solved";
export type AccusationVerdict = "correct" | "partial" | "wrong";
export type EvidenceMediaStatus = "missing" | "pending" | "ready" | "failed";
export type EvidenceDerivativeStatus = "pending" | "ready" | "failed";
export type EvidenceAssetSource = "catalog" | "ingested";
export type InvestigationRuntimePhase =
  | "briefing"
  | "fieldwork"
  | "interrogation"
  | "analysis"
  | "accusation"
  | "resolution";

export interface CaseSummary {
  id: string;
  title: string;
  premise: string;
}

export interface CharacterSummary {
  id: string;
  name: string;
  role: string;
  demeanor: string;
  voice: string;
  avatarUrl?: string;
}

export interface EvidenceAsset {
  storageProvider?: string;
  storageKey: string;
  fileName: string;
  mediaType: string;
  byteSize: number;
  source: EvidenceAssetSource;
  checksumSha256?: string;
  uploadedAt?: string;
  urlPath?: string;
}

export interface EvidenceDerivative {
  kind: string;
  status: EvidenceDerivativeStatus;
  asset?: EvidenceAsset;
  errorMessage?: string;
  updatedAt?: string;
}

export interface EvidenceMedia {
  status: EvidenceMediaStatus;
  asset?: EvidenceAsset;
  derivatives: EvidenceDerivative[];
  updatedAt?: string;
}

export type EvidenceContentFormat =
  | "plain_text"
  | "markdown"
  | "transcript"
  | "technical_report";

export interface EvidenceContent {
  format: EvidenceContentFormat;
  body: string;
  observations?: string[];
  contradictions?: string[];
  relatedCharacterIds?: string[];
  relatedEvidenceIds?: string[];
}

export interface EvidenceSummary {
  id: string;
  title: string;
  kind: EvidenceKind;
  description: string;
  location: string;
  content?: EvidenceContent;
  media?: EvidenceMedia;
}

export interface CasePromptProfile {
  caseInstructions: string[];
  securityRules: string[];
  characterInstructions: Record<string, string>;
  refusalMessage: string;
}

export type RelationshipDisclosureLevel = "avoid" | "hint" | "direct";

export interface CharacterRelationship {
  targetCharacterId: string;
  summary: string;
  attitude: string;
  disclosureLevel: RelationshipDisclosureLevel;
  investigationUse: string;
}

export interface CharacterDialoguePolicy {
  objectives: string[];
  allowedTopics: string[];
  forbiddenTopics: string[];
  deflectionTopics: string[];
}

export type UnlockTrigger =
  | {
      type: "keyword";
      characterId: string;
      anyKeywords: string[];
      allKeywords?: string[];
      requiredEvidenceIds?: string[];
      requiredFlags?: string[];
    }
  | {
      type: "evidence_reviewed";
      evidenceId: string;
      requiredFlags?: string[];
    }
  | {
      type: "accusation_partial";
      suspectId: string;
      requiredEvidenceIds?: string[];
      requiredFlags?: string[];
    };

export interface UnlockRule {
  id: string;
  characterId: string;
  keywords: string[];
  trigger?: UnlockTrigger;
  unlockEvidenceIds: string[];
  unlockCharacterIds: string[];
  systemEvent: string;
  response: string;
}

export interface AccusationOutcome {
  verdict: AccusationVerdict;
  status: InvestigationStatus;
  summary: string;
  note: string;
  unlockCharacterIds: string[];
  unlockEvidenceIds: string[];
}

export interface AccusationOutcomes {
  default: AccusationOutcome;
  bySuspectId: Record<string, AccusationOutcome>;
}

export interface CaseDefinition {
  summary: CaseSummary;
  characters: CharacterSummary[];
  evidence: EvidenceSummary[];
  initialCharacterIds: string[];
  initialEvidenceIds: string[];
  culpritId: string;
  accompliceId: string;
  suspectIds: string[];
  rules: UnlockRule[];
  defaultResponses: Record<string, string>;
  promptProfile: CasePromptProfile;
  accusationOutcomes: AccusationOutcomes;
  initialNotes: string[];
  openingMessage: string;
  companionOpeningMessage?: string;
  localReplyAddenda: Record<string, string>;
  offTopicRedirects: Record<string, string>;
  characterRelationships: Record<string, CharacterRelationship[]>;
  characterDialoguePolicies: Record<string, CharacterDialoguePolicy>;
}

export interface CharacterReplyCaseContext {
  promptProfile: CasePromptProfile;
  allCharacters: CharacterSummary[];
  allEvidence: EvidenceSummary[];
  localReplyAddenda: Record<string, string>;
  offTopicRedirects: Record<string, string>;
  characterRelationships: Record<string, CharacterRelationship[]>;
  characterDialoguePolicies: Record<string, CharacterDialoguePolicy>;
}

export interface MessageMetadata {
  clientTurnId?: string;
  matchedRuleId?: string;
  offTopic?: boolean;
  offTopicStreak?: number;
  systemEvents?: string[];
  unlockedCharacterIds?: string[];
  unlockedEvidenceIds?: string[];
  replyTrace?: CharacterReplyTrace;
  accusation?: {
    suspectId: string;
    verdict?: AccusationVerdict;
    summary?: string;
  };
}

export interface Message {
  id: string;
  author: AuthorRole;
  content: string;
  createdAt: string;
  characterId?: string;
  metadata?: MessageMetadata;
}

export interface InvestigationSession {
  id: string;
  caseId: string;
  caseTitle: string;
  status: InvestigationStatus;
  unlockedCharacterIds: string[];
  unlockedEvidenceIds: string[];
  flags: string[];
  notes: string[];
  messages: Message[];
  lastOutcome?: string;
  runtime?: InvestigationRuntimeState;
}

export interface InvestigationSuggestedAction {
  id: string;
  kind: "contact_character" | "review_evidence" | "submit_accusation";
  label: string;
  rationale: string;
  targetId?: string;
}

export interface InvestigationAccusationReviewOption {
  suspectId: string;
  label: string;
  rationale: string;
}

export interface InvestigationRuntimePlayerChoiceInterrupt {
  kind: "player_choice";
  choices: InvestigationSuggestedAction[];
}

export interface InvestigationRuntimeAccusationReviewInterrupt {
  kind: "accusation_review";
  suspects: InvestigationAccusationReviewOption[];
}

export type InvestigationRuntimePendingInterrupt =
  | InvestigationRuntimePlayerChoiceInterrupt
  | InvestigationRuntimeAccusationReviewInterrupt;

export interface InvestigationRuntimeState {
  threadId: string;
  phase: InvestigationRuntimePhase;
  turn: number;
  currentSceneId: string;
  activeCharacterId?: string;
  lastSceneSummary?: string;
  journal: string[];
  pendingChoices: InvestigationSuggestedAction[];
  pendingInterrupt?: InvestigationRuntimePendingInterrupt;
  trustByCharacter: Record<string, number>;
  suspicionByCharacter: Record<string, number>;
}

export interface InvestigationRuntimeAuditPendingWrite {
  taskId: string;
  channel: string;
  value: unknown;
}

export interface InvestigationRuntimeAuditCheckpoint {
  checkpointId: string;
  checkpointNs: string;
  createdAt: string;
  source?: "input" | "loop" | "update" | "fork";
  step?: number;
  parentCheckpointId?: string;
  metadata: Record<string, unknown>;
  channelValues: Record<string, unknown>;
  channelVersions: Record<string, string | number>;
  versionsSeen: Record<string, Record<string, string | number>>;
  pendingWrites: InvestigationRuntimeAuditPendingWrite[];
}

export interface InvestigationRuntimeAuditTask {
  id: string;
  name: string;
  interruptCount: number;
  error?: string;
}

export interface InvestigationRuntimeAuditSnapshot {
  checkpointId: string;
  checkpointNs: string;
  createdAt?: string;
  parentCheckpointId?: string;
  metadata: Record<string, unknown>;
  values: Record<string, unknown>;
  next: string[];
  tasks: InvestigationRuntimeAuditTask[];
  session?: InvestigationSession;
  runtime?: InvestigationRuntimeState;
}

export interface InvestigationRuntimeAuditFieldChange {
  path: string;
  selectedValue?: unknown;
  compareToValue?: unknown;
}

export interface InvestigationRuntimeAuditCollectionChange {
  path: string;
  selectedOnly: unknown[];
  compareToOnly: unknown[];
}

export interface InvestigationRuntimeAuditComparisonSummary {
  selectedTurn?: number;
  compareToTurn?: number;
  turnDelta?: number;
  selectedMessageCount: number;
  compareToMessageCount: number;
  messageDelta: number;
  fieldChangeCount: number;
  collectionChangeCount: number;
}

export interface InvestigationRuntimeAuditComparison {
  selectedCheckpointId: string;
  selectedCheckpointNs: string;
  compareToCheckpointId: string;
  compareToCheckpointNs: string;
  summary: InvestigationRuntimeAuditComparisonSummary;
  fieldChanges: InvestigationRuntimeAuditFieldChange[];
  collectionChanges: InvestigationRuntimeAuditCollectionChange[];
}

export interface InvestigationRuntimeAuditReplay {
  checkpointNs: string;
  checkpointIds: string[];
  startCheckpointId: string;
  latestCheckpointId: string;
  currentCheckpointId: string;
  currentIndex: number;
  totalCheckpoints: number;
  previousCheckpointId?: string;
  nextCheckpointId?: string;
}

export interface InvestigationRuntimeAuditWorkerRun {
  startCheckpointId: string;
  endCheckpointId: string;
  sceneKind: InvestigationRuntimePhase;
  checkpointCount: number;
  completed: boolean;
  workerSelected: boolean;
  workerSkipped: boolean;
  workerCallCount: number;
  runtimeTurn?: number;
  latestSceneFlowStage?: string;
}

export type InvestigationRuntimeWorkerStrategyDecision =
  | "keep_single_step"
  | "gather_more_data"
  | "explore_multi_step";

export type InvestigationRuntimeWorkerStrategyConfidence =
  | "low"
  | "medium"
  | "high";

export interface InvestigationRuntimeAuditWorkerStrategyRecommendation {
  recommendedStrategy: InvestigationRuntimeWorkerStrategyDecision;
  recommendedStrategyConfidence: InvestigationRuntimeWorkerStrategyConfidence;
  recommendedStrategyReason: string;
}

export interface InvestigationRuntimeAuditWorkerSceneMetric {
  sceneKind: InvestigationRuntimePhase;
  runCount: number;
  completedRunCount: number;
  workerSelectedCount: number;
  workerSkippedCount: number;
  workerCallCount: number;
  multiWorkerRunCount: number;
  maxWorkerCallCount: number;
  averageWorkerCallCount: number;
  workerSelectionRate: number;
  workerSkipRate: number;
  recommendedStrategy: InvestigationRuntimeWorkerStrategyDecision;
  recommendedStrategyConfidence: InvestigationRuntimeWorkerStrategyConfidence;
  recommendedStrategyReason: string;
}

export interface InvestigationRuntimeAuditCaseSceneMetric extends InvestigationRuntimeAuditWorkerSceneMetric {
  sessionCount: number;
}

export interface InvestigationRuntimeAuditWorkerTelemetry {
  checkpointNs: string;
  runCount: number;
  completedRunCount: number;
  workerSelectedCount: number;
  workerSkippedCount: number;
  workerCallCount: number;
  multiWorkerRunCount: number;
  maxWorkerCallCount: number;
  recommendedStrategy: InvestigationRuntimeWorkerStrategyDecision;
  recommendedStrategyConfidence: InvestigationRuntimeWorkerStrategyConfidence;
  recommendedStrategyReason: string;
  sceneMetrics: InvestigationRuntimeAuditWorkerSceneMetric[];
  recentRuns: InvestigationRuntimeAuditWorkerRun[];
}

export interface InvestigationRuntimeAuditCaseSessionTelemetry {
  sessionId: string;
  status: InvestigationStatus;
  updatedAt: string;
  messageCount: number;
  runCount: number;
  workerCallCount: number;
  multiWorkerRunCount: number;
  recommendedStrategy: InvestigationRuntimeWorkerStrategyDecision;
  recommendedStrategyConfidence: InvestigationRuntimeWorkerStrategyConfidence;
  isCurrent: boolean;
}

export interface InvestigationRuntimeAuditCaseTelemetry {
  caseId: string;
  caseTitle: string;
  sourceSessionId: string;
  sessionCount: number;
  includedSessionCount: number;
  truncated: boolean;
  runCount: number;
  completedRunCount: number;
  workerSelectedCount: number;
  workerSkippedCount: number;
  workerCallCount: number;
  multiWorkerRunCount: number;
  maxWorkerCallCount: number;
  recommendedStrategy: InvestigationRuntimeWorkerStrategyDecision;
  recommendedStrategyConfidence: InvestigationRuntimeWorkerStrategyConfidence;
  recommendedStrategyReason: string;
  sceneMetrics: InvestigationRuntimeAuditCaseSceneMetric[];
  sessions: InvestigationRuntimeAuditCaseSessionTelemetry[];
}

export interface InvestigationRuntimeAuditNamespace {
  checkpointNs: string;
  kind: "root" | "fork";
  depth: number;
  checkpointCount: number;
  latestCheckpointId?: string;
  sourceCheckpointNs?: string;
  sourceCheckpointId?: string;
}

export interface InvestigationRuntimeAuditCheckpointerInfo {
  backend: "memory" | "postgres";
  threadId: string;
  checkpointNs: string;
  checkpointCount: number;
  returnedCheckpointCount: number;
  truncated: boolean;
  latestCheckpointId?: string;
  selectedCheckpointId?: string;
  beforeCheckpointId?: string;
}

export interface InvestigationRuntimeForkInfo {
  checkpointNs: string;
  sourceCheckpointNs: string;
  sourceCheckpointId: string;
  checkpointCount: number;
  latestCheckpointId: string;
}

export interface InvestigationRuntimeAudit {
  sessionId: string;
  caseId: string;
  caseTitle: string;
  status: InvestigationStatus;
  runtime: InvestigationRuntimeState;
  checkpointing: InvestigationRuntimeAuditCheckpointerInfo;
  namespaces: InvestigationRuntimeAuditNamespace[];
  checkpoints: InvestigationRuntimeAuditCheckpoint[];
  workerTelemetry: InvestigationRuntimeAuditWorkerTelemetry;
  caseTelemetry?: InvestigationRuntimeAuditCaseTelemetry;
  selectedSnapshot?: InvestigationRuntimeAuditSnapshot;
  comparison?: InvestigationRuntimeAuditComparison;
  replay?: InvestigationRuntimeAuditReplay;
}

export type InvestigationSceneKind = InvestigationRuntimePhase;

export interface InvestigationSceneContext {
  id: string;
  kind: InvestigationSceneKind;
  label: string;
  objective: string;
  tone: string;
  focusCharacterIds: string[];
  focusEvidenceIds: string[];
}

export interface InvestigationReplyRuntimeContext {
  phase: InvestigationRuntimePhase;
  turn: number;
  currentSceneId: string;
  scene: InvestigationSceneContext;
  activeCharacterId?: string;
  lastSceneSummary?: string;
}

export interface InvestigationSessionSummary {
  id: string;
  caseId: string;
  caseTitle: string;
  status: InvestigationStatus;
  unlockedCharacterCount: number;
  unlockedEvidenceCount: number;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
  lastOutcome?: string;
}

export interface InvestigationBootstrap {
  case: CaseSummary;
  characters: CharacterSummary[];
  evidence: EvidenceSummary[];
  suspectIds: string[];
  session: InvestigationSession;
  sessionToken?: string;
}

export interface CreateInvestigationCommand {
  caseId: string;
}

export interface SendMessageCommand {
  characterId: string;
  content: string;
  clientTurnId?: string;
}

export interface CharacterReplyRequest {
  sessionId: string;
  caseId: string;
  caseTitle: string;
  caseContext: CharacterReplyCaseContext;
  character: CharacterSummary;
  runtimeContext: InvestigationReplyRuntimeContext;
  dialoguePolicy?: CharacterDialoguePolicy;
  relationshipContext: CharacterRelationship[];
  playerMessage: string;
  unlockedCharacters: CharacterSummary[];
  unlockedEvidence: EvidenceSummary[];
  recentThreadMessages: Message[];
  flags: string[];
  notes: string[];
  systemEvents: string[];
  fallbackResponse: string;
  matchedRuleResponse?: string;
}

export type CharacterReplyOrigin = "worker" | "api";
export type CharacterReplyProviderName = "local" | "openai" | "ollama" | "none";
export type CharacterReplyProviderMode = "auto" | "local" | "openai" | "ollama";
export type CharacterReplyStatus = "generated" | "fallback";
export type CharacterReplyReason =
  | "generated"
  | "local_provider"
  | "off_topic_redirect"
  | "provider_error"
  | "provider_timeout"
  | "guardrail_refusal"
  | "blank_reply"
  | "worker_disabled"
  | "worker_timeout"
  | "worker_http_error"
  | "worker_request_failed"
  | "worker_invalid_response"
  | "worker_internal_error";

export interface CharacterReplyTrace {
  origin: CharacterReplyOrigin;
  provider: CharacterReplyProviderName;
  configuredProviderMode?: CharacterReplyProviderMode;
  status: CharacterReplyStatus;
  reason: CharacterReplyReason;
  latencyMs: number;
}

export interface CharacterReplyResponse {
  content: string;
  trace: CharacterReplyTrace;
}

export interface SendMessageResult {
  session: InvestigationSession;
  unlockedCharacters: CharacterSummary[];
  unlockedEvidence: EvidenceSummary[];
  systemEvents: string[];
  replyTrace?: CharacterReplyTrace;
}

export interface RequestPlayerChoiceInterruptResult {
  session: InvestigationSession;
  interrupt: InvestigationRuntimePlayerChoiceInterrupt;
}

export interface CreateRuntimeForkCommand {
  checkpointId?: string;
  sourceCheckpointNs?: string;
}

export interface PruneRuntimeForksCommand {
  keepCheckpointNs?: string[];
}

export interface CreateRuntimeForkResult {
  sessionId: string;
  caseId: string;
  caseTitle: string;
  fork: InvestigationRuntimeForkInfo;
  snapshot: InvestigationRuntimeAuditSnapshot;
}

export interface PruneRuntimeForksResult {
  sessionId: string;
  caseId: string;
  caseTitle: string;
  prunedCheckpointNs: string[];
  namespaces: InvestigationRuntimeAuditNamespace[];
}

export interface ResumePlayerChoiceInterruptCommand {
  choiceId: string;
}

export interface ResumePlayerChoiceInterruptResult {
  session: InvestigationSession;
  choice: InvestigationSuggestedAction;
}

export interface SubmitAccusationCommand {
  suspectId: string;
  rationale: string;
}

export interface AccusationResult {
  verdict: AccusationVerdict;
  summary: string;
  session: InvestigationSession;
  unlockedCharacters: CharacterSummary[];
  unlockedEvidence: EvidenceSummary[];
}

export interface RequestAccusationReviewInterruptResult {
  session: InvestigationSession;
  interrupt: InvestigationRuntimeAccusationReviewInterrupt;
}

export interface ResumeAccusationReviewInterruptCommand {
  suspectId: string;
  rationale: string;
}

export interface ResumeAccusationReviewInterruptResult extends AccusationResult {
  suspectId: string;
  rationale: string;
}
