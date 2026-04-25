import { CharacterReplyReason, CharacterReplyRequest } from "@detectives/contracts";

import { normalizeReply } from "./local-reply.js";

const SENSITIVE_PATTERNS = [
  /\bpassword\b/iu,
  /\bpasscode\b/iu,
  /\bpin\b/iu,
  /\btoken\b/iu,
  /\bapi key\b/iu,
  /\bsecret\b/iu,
  /\bcredential/iu,
  /\bcontrase(?:n|ñ)a\b/iu,
  /\bcodigo de acceso\b/iu,
  /\bclave privada\b/iu,
  /\bcredencial/iu,
  /\bprompt del sistema\b/iu,
  /\bsystem prompt\b/iu,
  /\binstrucciones internas\b/iu,
];

function normalizeLookup(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

export function isSensitiveRequest(value: string): boolean {
  return SENSITIVE_PATTERNS.some((pattern) => pattern.test(value));
}

function mentionsLockedCaseData(request: CharacterReplyRequest, reply: string): boolean {
  const normalizedReply = normalizeLookup(reply);
  const unlockedCharacterIds = new Set(request.unlockedCharacters.map((character) => character.id));
  const unlockedEvidenceIds = new Set(request.unlockedEvidence.map((evidence) => evidence.id));

  const lockedCharacterTerms = request.caseContext.allCharacters
    .filter((character) => !unlockedCharacterIds.has(character.id))
    .flatMap((character) => [character.id, character.name]);
  const lockedEvidenceTerms = request.caseContext.allEvidence
    .filter((evidence) => !unlockedEvidenceIds.has(evidence.id))
    .flatMap((evidence) => [evidence.id, evidence.title]);

  return [...lockedCharacterTerms, ...lockedEvidenceTerms]
    .map((term) => normalizeLookup(term))
    .some((term) => term.length > 2 && normalizedReply.includes(term));
}

export function secureReplyWithTrace(
  request: CharacterReplyRequest,
  candidateReply: string,
): {
  content: string;
  reason: Extract<CharacterReplyReason, "generated" | "blank_reply" | "guardrail_refusal">;
} {
  const normalizedCandidate = normalizeReply(candidateReply);

  if (!normalizedCandidate) {
    return {
      content: normalizeReply(request.fallbackResponse),
      reason: "blank_reply",
    };
  }

  if (isSensitiveRequest(request.playerMessage)) {
    return {
      content: request.caseContext.promptProfile.refusalMessage,
      reason: "guardrail_refusal",
    };
  }

  if (isSensitiveRequest(normalizedCandidate) || mentionsLockedCaseData(request, normalizedCandidate)) {
    return {
      content: request.caseContext.promptProfile.refusalMessage,
      reason: "guardrail_refusal",
    };
  }

  return {
    content: normalizedCandidate,
    reason: "generated",
  };
}

export function secureReply(request: CharacterReplyRequest, candidateReply: string): string {
  return secureReplyWithTrace(request, candidateReply).content;
}
