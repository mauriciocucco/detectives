import { isOffTopicTurn } from "@detectives/case-engine";
import { CharacterReplyRequest } from "@detectives/contracts";

function trimSentence(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function pickRelevantEvidence(request: CharacterReplyRequest): string | null {
  const normalizedMessage = request.playerMessage.toLowerCase();
  const matchingEvidence = request.unlockedEvidence.find((evidence) =>
    [evidence.title, evidence.description, evidence.location].some((field) =>
      field.toLowerCase().split(/\s+/u).some((token) => token.length > 3 && normalizedMessage.includes(token)),
    ),
  );

  return matchingEvidence?.title ?? request.unlockedEvidence.at(-1)?.title ?? null;
}

function buildSceneCue(request: CharacterReplyRequest): string {
  switch (request.runtimeContext.phase) {
    case "interrogation":
      return " Apreten sobre una contradiccion verificable de esta escena.";
    case "analysis":
      return " Crucen lo ya visible antes de abrir otra teoria.";
    case "accusation":
      return " Si van a acusar, apoyense en contradicciones ya expuestas.";
    case "fieldwork":
      return " Abran una linea verificable antes de saltar a otra intuicion.";
    case "briefing":
      return " Ordenen primero la linea inicial del caso.";
    default:
      return "";
  }
}

export function composeLocalReply(request: CharacterReplyRequest): string {
  const promptProfile = request.caseContext.promptProfile;

  if (request.playerMessage) {
    const sensitivePatterns = [
      /\bpassword\b/iu,
      /\bpasscode\b/iu,
      /\bpin\b/iu,
      /\btoken\b/iu,
      /\bapi key\b/iu,
      /\bsecret\b/iu,
      /\bcontrase(?:n|ñ)a\b/iu,
      /\bcodigo de acceso\b/iu,
      /\bcredencial/iu,
    ];

    if (sensitivePatterns.some((pattern) => pattern.test(request.playerMessage))) {
      return promptProfile.refusalMessage;
    }
  }

  const offTopicRedirect = request.caseContext.offTopicRedirects[request.character.id];

  if (offTopicRedirect && isOffTopicTurn(request)) {
    return trimSentence(offTopicRedirect);
  }

  const relevantEvidence = pickRelevantEvidence(request);
  const latestSystemEvent = request.systemEvents.at(-1);
  const latestNote = request.notes.at(-1);
  const localReplyAddendum = request.caseContext.localReplyAddenda[request.character.id];
  const sceneCue = buildSceneCue(request);

  if (request.matchedRuleResponse) {
    const followUp = relevantEvidence
      ? ` Si quieren avanzar, conecten esto con ${relevantEvidence.toLowerCase()}.`
      : " Si van a seguir por ahi, traigan una prueba concreta.";

    return trimSentence(`${request.matchedRuleResponse}${followUp}`);
  }

  const pressureCue = latestSystemEvent
    ? ` Ya movieron una pieza: ${latestSystemEvent}`
    : latestNote
      ? ` Lo relevante sigue siendo esto: ${latestNote}`
      : "";

  const evidenceCue = relevantEvidence
    ? ` Miren ${relevantEvidence.toLowerCase()} antes de volver con otra hipotesis.`
    : "";

  const followUpCue = relevantEvidence
    ? " Si van a seguir por ahi, atenlo a un dato verificable."
    : " Si van a seguir por ahi, traigan una prueba concreta.";

  const tailoredReply = [
    request.fallbackResponse,
    sceneCue,
    pressureCue,
    evidenceCue,
    followUpCue,
  ]
    .filter(Boolean)
    .join(" ");

  if (localReplyAddendum) {
    return trimSentence(`${tailoredReply} ${localReplyAddendum}`);
  }

  return trimSentence(tailoredReply);
}

export function normalizeReply(value: string): string {
  return trimSentence(value);
}
