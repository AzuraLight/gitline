/**
 * Why an AI commit message could not be generated (1.15.0). The panel turns the code into the hint
 * next to the commit box; `detail` carries the model's own words when it has any.
 */

export type AiMessageErrorCode = "no-api" | "no-models" | "no-changes" | "refused" | "empty-answer";

export class AiMessageError extends Error {
  readonly code: AiMessageErrorCode;
  /** What the model or VS Code said, for "no-models" (what is available) and "refused" (why). */
  readonly detail: string;

  constructor(code: AiMessageErrorCode, detail = "") {
    super(detail ? `${code}: ${detail}` : code);
    this.name = "AiMessageError";
    this.code = code;
    this.detail = detail;
  }
}
