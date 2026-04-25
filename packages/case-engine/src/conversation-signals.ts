import {
  CharacterReplyRequest,
  CharacterSummary,
  EvidenceSummary,
  Message,
} from "@detectives/contracts";

type InvestigationSignalContext = Pick<
  CharacterReplyRequest,
  "character" | "playerMessage" | "unlockedCharacters" | "unlockedEvidence"
>;

type OffTopicStreakContext = Omit<InvestigationSignalContext, "playerMessage">;

const SMALL_TALK_PATTERNS = [
  /\b(hola|buenas|buen dia|buenas tardes|buenas noches|hey|che)\b/iu,
  /\b(todo bien|como va|como andas|como estas|que tal)\b/iu,
  /\b(gracias|ok|dale|perfecto|joya|jaja|ajaj|genial)\b/iu,
];

const OFF_TOPIC_QUESTION_PATTERNS = [
  /\?/u,
  /\b(como|que|quien|cuando|donde|por que|porque|cual|cuanto|cuanta|cuantos|cuantas)\b/iu,
];

const OFF_TOPIC_TOPIC_KEYWORDS = [
  "familia",
  "hijos",
  "novio",
  "novia",
  "boca",
  "river",
  "partido",
  "clima",
  "comida",
  "vacaciones",
];

const INVESTIGATION_KEYWORDS = [
  "cronologia",
  "acceso",
  "movil",
  "telefono",
  "camioneta",
  "llave",
  "rescate",
  "audio",
  "contrato",
  "cautiverio",
  "medano",
  "bosque",
  "horario",
  "ruta",
  "peaje",
  "arena",
  "victima",
  "secuestro",
  "sospech",
  "teoria",
  "culp",
  "prueba",
  "dato",
  "coartada",
];

function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function extractTokens(value: string): string[] {
  return normalizeText(value)
    .split(/\W+/u)
    .filter((token) => token.length >= 4);
}

function hasTokenOverlap(normalizedMessage: string, values: string[]): boolean {
  return values.some((token) => normalizedMessage.includes(token));
}

export function hasInvestigationSignal(context: InvestigationSignalContext): boolean {
  const normalizedMessage = normalizeText(context.playerMessage);

  if (hasTokenOverlap(normalizedMessage, INVESTIGATION_KEYWORDS)) {
    return true;
  }

  const entityTokens = [
    ...context.unlockedCharacters
      .filter((character) => character.id !== context.character.id)
      .flatMap((character) => extractTokens(`${character.name} ${character.role}`)),
    ...context.unlockedEvidence.flatMap((evidence) =>
      extractTokens(`${evidence.title} ${evidence.description} ${evidence.location}`),
    ),
  ];

  return hasTokenOverlap(normalizedMessage, entityTokens);
}

export function isOffTopicTurn(context: InvestigationSignalContext): boolean {
  const normalizedMessage = normalizeText(context.playerMessage).trim();

  if (!normalizedMessage || hasInvestigationSignal(context)) {
    return false;
  }

  return (
    SMALL_TALK_PATTERNS.some((pattern) => pattern.test(normalizedMessage)) ||
    OFF_TOPIC_QUESTION_PATTERNS.some((pattern) => pattern.test(normalizedMessage)) ||
    hasTokenOverlap(normalizedMessage, OFF_TOPIC_TOPIC_KEYWORDS)
  );
}

function resolveHistoricalOffTopicState(
  message: Message,
  context: OffTopicStreakContext,
): boolean {
  if (typeof message.metadata?.offTopic === "boolean") {
    return message.metadata.offTopic;
  }

  return isOffTopicTurn({
    ...context,
    playerMessage: message.content,
  });
}

export function getOffTopicStreak(
  messages: Message[],
  characterId: string,
  context: OffTopicStreakContext,
): number {
  let streak = 0;

  for (const message of [...messages].reverse()) {
    if (message.author !== "player" || message.characterId !== characterId) {
      continue;
    }

    if (!resolveHistoricalOffTopicState(message, context)) {
      break;
    }

    streak += 1;
  }

  return streak;
}

export type { InvestigationSignalContext, OffTopicStreakContext, CharacterSummary, EvidenceSummary };
