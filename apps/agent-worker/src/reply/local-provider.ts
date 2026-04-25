import { CharacterReplyProvider, ProviderInput } from "./providers.js";

export class LocalReplyProvider implements CharacterReplyProvider {
  readonly name = "local";

  async generateReply(input: ProviderInput): Promise<string> {
    return input.fallbackReply;
  }
}
