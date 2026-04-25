import { randomUUID } from "node:crypto";

import { Injectable } from "@nestjs/common";

/**
 * Stores and validates opaque session tokens that bind a client
 * to its investigation session, preventing unauthorized access
 * to other players' sessions.
 */
@Injectable()
export class SessionTokenStore {
  private readonly tokens = new Map<string, string>();

  generate(sessionId: string): string {
    const token = randomUUID();

    this.tokens.set(sessionId, token);

    return token;
  }

  set(sessionId: string, token: string): void {
    this.tokens.set(sessionId, token);
  }

  validate(sessionId: string, token: string): boolean {
    const stored = this.tokens.get(sessionId);

    return stored !== undefined && stored === token;
  }
}
