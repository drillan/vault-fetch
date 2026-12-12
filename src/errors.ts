import type { ChallengeKind } from "./challenge.js";

/** The engine is missing, failed to start or close, or failed before a page could be opened. */
export class EngineError extends Error {
  override name = "EngineError";
}

/** The server answered with a status of 400 or above. */
export class HttpStatusError extends Error {
  override name = "HttpStatusError";

  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** A bot check was still shown when the time limit was reached. */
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

/** The --selector value matches no element or is not a valid selector. */
export class SelectorError extends Error {
  override name = "SelectorError";
}

/** The page or PDF was fetched, but no content could be extracted from it. */
export class NoContentError extends Error {
  override name = "NoContentError";
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** An option combination that cannot work, found after the page was fetched. */
export class OptionError extends Error {
  override name = "OptionError";
}
