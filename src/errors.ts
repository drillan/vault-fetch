import type { ChallengeKind } from "./challenge.js";

export class EngineError extends Error {
  override name = "EngineError";
}

export class HttpStatusError extends Error {
  override name = "HttpStatusError";

  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export class ChallengeError extends Error {
  override name = "ChallengeError";

  constructor(
    url: string,
    readonly kind: ChallengeKind,
    readonly status: number | null,
  ) {
    super(`Bot check (${kind}) did not clear within the timeout: ${url}`);
  }
}

export class SelectorError extends Error {
  override name = "SelectorError";
}

export class SessionError extends Error {
  override name = "SessionError";
}

export class NoContentError extends Error {
  override name = "NoContentError";
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class OptionError extends Error {
  override name = "OptionError";
}
