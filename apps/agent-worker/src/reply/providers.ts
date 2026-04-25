import { CharacterReplyProviderName, CharacterReplyRequest } from "@detectives/contracts";

export type ProviderInput = {
  request: CharacterReplyRequest;
  replyPlan: string;
  fallbackReply: string;
};

export interface CharacterReplyProvider {
  readonly name: Exclude<CharacterReplyProviderName, "none">;
  generateReply(input: ProviderInput): Promise<string>;
}
