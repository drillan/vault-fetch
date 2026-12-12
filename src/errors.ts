/** The engine is missing, failed to start, or failed before a page could be opened. */
export class EngineError extends Error {
  override name = "EngineError";
}
