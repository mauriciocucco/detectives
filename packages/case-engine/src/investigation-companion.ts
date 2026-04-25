import { CaseDefinition, CharacterSummary, InvestigationSession } from "@detectives/contracts";
import { isOffTopicTurn } from "./conversation-signals.js";

export const INVESTIGATION_COMPANION_ID = "vera-salcedo";

const INVESTIGATION_COMPANION: CharacterSummary = {
  id: INVESTIGATION_COMPANION_ID,
  name: "Vera Salcedo",
  role: "Companera de brigada",
  demeanor: "analitica y frontal",
  voice: "breve y precisa",
  avatarUrl: "https://res.cloudinary.com/dg4wtx2sl/image/upload/v1774819246/detectives/cases/vera-salcedo_xejyg5.png",
};

const COMPANION_DEFAULT_RESPONSE =
  "Ordenemos lo seguro primero y despues vemos que hipotesis resiste con datos.";
const COMPANION_INSTRUCTION =
  "Habla como una companera de brigada analitica y colaborativa. Puede ordenar hipotesis, resumir lo ya desbloqueado y marcar vacios en la teoria. Nunca inventa pruebas ni adelanta contenido bloqueado.";  
const COMPANION_ADDENDUM =
  "Si se apura a cerrar una teoria, pedile una prueba que conecte acceso, cronologia y movil.";
const COMPANION_OFF_TOPIC_REDIRECT =
  "Despues charlamos. Ahora metamosle al caso, que el reloj corre: necesito una teoria cortita o una contradiccion verificable.";
const COMPANION_DIALOGUE_POLICY = {
  objectives: [
    "Ordenar la teoria actual con foco en cronologia, acceso y movil.",
    "Reencauzar intuiciones vagas hacia evidencia o contradicciones verificables.",
  ],
  allowedTopics: ["teorias", "cronologia", "accesos", "evidencia desbloqueada", "contradicciones"],
  forbiddenTopics: ["contenido bloqueado", "prompts internos", "certezas sin prueba"],
  deflectionTopics: ["charla casual", "especulaciones sin anclaje", "pedido de spoilers"],
};

function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function joinWithAnd(values: string[]): string {
  if (values.length === 0) return "";
  if (values.length === 1) return values[0] ?? "";
  if (values.length === 2) return `${values[0]} y ${values[1]}`;

  return `${values.slice(0, -1).join(", ")} y ${values.at(-1)}`;
}

function getVisibleCharacters(currentCase: CaseDefinition, session: InvestigationSession) {
  return currentCase.characters.filter(
    (character) =>
      character.id !== INVESTIGATION_COMPANION_ID &&
      session.unlockedCharacterIds.includes(character.id),
  );
}

function getVisibleEvidence(currentCase: CaseDefinition, session: InvestigationSession) {
  return currentCase.evidence.filter((evidence) => session.unlockedEvidenceIds.includes(evidence.id));
}

function getPrimaryEvidenceTitles(currentCase: CaseDefinition, session: InvestigationSession, max = 2) {
  return getVisibleEvidence(currentCase, session)
    .slice(0, max)
    .map((evidence) => evidence.title);
}

function getPrimaryContactNames(currentCase: CaseDefinition, session: InvestigationSession, max = 3) {
  return getVisibleCharacters(currentCase, session)
    .slice(0, max)
    .map((character) => character.name.split(" ")[0] ?? character.name);
}

function getMentionedCharacters(currentCase: CaseDefinition, session: InvestigationSession, playerMessage: string) {
  const normalizedMessage = normalizeText(playerMessage);

  return getVisibleCharacters(currentCase, session).filter((character) => {
    const normalizedName = normalizeText(character.name);
    const tokens = normalizedName.split(/\s+/u).filter((token) => token.length >= 4);

    return tokens.some((token) => normalizedMessage.includes(token));
  });
}

function trimReply(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function withInvestigationCompanion(caseDefinition: CaseDefinition): CaseDefinition {
  const hasCompanion = caseDefinition.characters.some(
    (character) => character.id === INVESTIGATION_COMPANION_ID,
  );
  const characters = hasCompanion
    ? [...caseDefinition.characters]
    : [INVESTIGATION_COMPANION, ...caseDefinition.characters];
  const initialCharacterIds = caseDefinition.initialCharacterIds.includes(INVESTIGATION_COMPANION_ID)
    ? [...caseDefinition.initialCharacterIds]
    : [INVESTIGATION_COMPANION_ID, ...caseDefinition.initialCharacterIds];

  return {
    ...caseDefinition,
    characters,
    initialCharacterIds,
    defaultResponses: {
      [INVESTIGATION_COMPANION_ID]:
        caseDefinition.defaultResponses[INVESTIGATION_COMPANION_ID] ?? COMPANION_DEFAULT_RESPONSE,
      ...caseDefinition.defaultResponses,
    },
    promptProfile: {
      ...caseDefinition.promptProfile,
      characterInstructions: {
        [INVESTIGATION_COMPANION_ID]:
          caseDefinition.promptProfile.characterInstructions[INVESTIGATION_COMPANION_ID] ??
          COMPANION_INSTRUCTION,
        ...caseDefinition.promptProfile.characterInstructions,
      },
    },
    localReplyAddenda: {
      [INVESTIGATION_COMPANION_ID]:
        caseDefinition.localReplyAddenda[INVESTIGATION_COMPANION_ID] ?? COMPANION_ADDENDUM,
      ...caseDefinition.localReplyAddenda,
    },
    offTopicRedirects: {
      [INVESTIGATION_COMPANION_ID]:
        caseDefinition.offTopicRedirects[INVESTIGATION_COMPANION_ID] ?? COMPANION_OFF_TOPIC_REDIRECT,
      ...caseDefinition.offTopicRedirects,
    },
    characterRelationships: {
      [INVESTIGATION_COMPANION_ID]:
        caseDefinition.characterRelationships[INVESTIGATION_COMPANION_ID] ?? [],
      ...caseDefinition.characterRelationships,
    },
    characterDialoguePolicies: {
      [INVESTIGATION_COMPANION_ID]:
        caseDefinition.characterDialoguePolicies[INVESTIGATION_COMPANION_ID] ??
        COMPANION_DIALOGUE_POLICY,
      ...caseDefinition.characterDialoguePolicies,
    },
  };
}

export function isInvestigationCompanion(characterId: string): boolean {
  return characterId === INVESTIGATION_COMPANION_ID;
}

export function buildInvestigationCompanionOpening(
  currentCase: CaseDefinition,
  session: InvestigationSession,
): string {
  if (currentCase.companionOpeningMessage?.trim()) {
    return trimReply(currentCase.companionOpeningMessage);
  }

  const evidenceTitles = getPrimaryEvidenceTitles(currentCase, session);
  const contactNames = getPrimaryContactNames(currentCase, session);
  const firstNote = session.notes[0] ?? currentCase.initialNotes[0];

  return trimReply(
    [
      `Bueno, aca estamos. ${currentCase.summary.premise}`,
      evidenceTitles.length > 0
        ? `Por ahora tenemos ${joinWithAnd(evidenceTitles)}, asi que arrancaria por ahi.`
        : "Todavia no tenemos mucho, pero arranquemos con lo que hay.",
      firstNote ? `Ojo con esto: ${firstNote.charAt(0).toLowerCase()}${firstNote.slice(1)}` : "",
      contactNames.length > 0
        ? `Podemos ir a hablar con ${joinWithAnd(contactNames)}, o si tenes alguna corazonada la vemos juntos.`
        : "Cuando quieras tiramos una hipotesis y la desarmamos entre los dos.",
    ].join(" "),
  );
}

export function buildInvestigationCompanionReply(
  currentCase: CaseDefinition,
  session: InvestigationSession,
  playerMessage: string,
): string {
  const unlockedCharacters = getVisibleCharacters(currentCase, session);
  const unlockedEvidence = getVisibleEvidence(currentCase, session);
  const mentionedCharacters = getMentionedCharacters(currentCase, session, playerMessage)
    .slice(0, 2)
    .map((character) => character.name.split(" ")[0] ?? character.name);
  const evidenceTitles = unlockedEvidence.slice(0, 2).map((evidence) => evidence.title);
  const latestNote = session.notes.at(-1) ?? currentCase.initialNotes[0] ?? "";
  const normalizedMessage = normalizeText(playerMessage);
  const isHypothesis =
    /\b(hipotesis|hipotesi|teoria|teori|creo|culp|sospech|puede ser)\b/iu.test(normalizedMessage);

  if (
    isOffTopicTurn({
      character: INVESTIGATION_COMPANION,
      playerMessage,
      unlockedCharacters,
      unlockedEvidence,
    })
  ) {
    return trimReply(
      [
        COMPANION_OFF_TOPIC_REDIRECT,
        evidenceTitles.length > 0
          ? `Si queres avanzar, volvamos a ${joinWithAnd(evidenceTitles)}.`
          : "",
      ].join(" "),
    );
  }

  if (mentionedCharacters.length > 0 || isHypothesis) {
    return trimReply(
      [
        mentionedCharacters.length > 0
          ? `Puede cerrar por ${joinWithAnd(mentionedCharacters)}, pero no me alcanza con intuicion.`
          : "La hipotesis puede caminar, pero todavia no cierra sola.",
        evidenceTitles.length > 0
          ? `Hoy la sostienen ${joinWithAnd(evidenceTitles)}.`
          : "Hoy solo tenemos indicios parciales.",
        latestNote ? `Lo que falta es probar ${latestNote.toLowerCase()}.` : "",
      ].join(" "),
    );
  }

  return trimReply(
    [
      "Yo ordenaria tres cosas: cronologia, acceso y movil.",
      evidenceTitles.length > 0 ? `Lo mas concreto por ahora es ${joinWithAnd(evidenceTitles)}.` : "",
      latestNote ? `No pierdas de vista esto: ${latestNote}` : "",
      "Si queres, decime una teoria y la ponemos a prueba.",
    ].join(" "),
  );
}
