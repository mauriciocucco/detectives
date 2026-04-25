import { getCaseDefinition, prepareMessageTurn, startInvestigation } from "@detectives/case-engine";

export const CASE_ID = "la-noche-del-medano";

export function createReplyRequest(playerMessage = "Necesito una linea de tiempo verificable.") {
  const bootstrap = startInvestigation(CASE_ID);
  const prepared = prepareMessageTurn(bootstrap.session, {
    characterId: "celeste-ibarra",
    content: playerMessage,
  });

  return prepared.replyRequest;
}

export async function loadWorkerModules() {
  const securityModule = await import("../../dist/reply/security.js");
  const localReplyModule = await import("../../dist/reply/local-reply.js");
  const openaiProviderModule = await import("../../dist/reply/openai-provider.js");
  const providerFactoryModule = await import("../../dist/reply/provider-factory.js");
  const replyServiceModule = await import("../../dist/reply/reply-service.js");

  return {
    ...securityModule,
    ...localReplyModule,
    ...openaiProviderModule,
    ...providerFactoryModule,
    ...replyServiceModule,
  };
}

export function getRefusalMessage() {
  return getCaseDefinition(CASE_ID).promptProfile.refusalMessage;
}
