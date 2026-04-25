import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from "@nestjs/common";

import { InvestigationsRepository } from "./investigations.repository";
import { SessionTokenStore } from "./session-token.store";

const SESSION_TOKEN_HEADER = "x-session-token";

type IncomingRequest = {
  params?: Record<string, string>;
  headers: Record<string, string | string[] | undefined>;
};

/**
 * Guard that validates the `X-Session-Token` header against the
 * `:sessionId` route param. Applied to all routes that operate
 * on an existing investigation session.
 *
 * Falls back to the database when the in-memory store has no
 * entry (e.g. after a server restart).
 */
@Injectable()
export class SessionTokenGuard implements CanActivate {
  constructor(
    private readonly tokenStore: SessionTokenStore,
    private readonly repository: InvestigationsRepository,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<IncomingRequest>();
    const sessionId = request.params?.sessionId;

    if (!sessionId) {
      return true;
    }

    const token = request.headers[SESSION_TOKEN_HEADER];

    if (typeof token !== "string" || !token) {
      throw new ForbiddenException("Missing session token.");
    }

    if (this.tokenStore.validate(sessionId, token)) {
      return true;
    }

    if (this.repository.isEnabled()) {
      const storedToken = await this.repository.getSessionToken(sessionId);

      if (storedToken && storedToken === token) {
        this.tokenStore.set(sessionId, storedToken);
        return true;
      }
    }

    throw new ForbiddenException("Invalid session token.");
  }
}
