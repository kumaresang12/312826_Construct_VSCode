/**
 * Journey domain errors.
 * @module journey/errors
 */

export const JourneyErrorCode = {
  DUPLICATE_NODE_ID: 'DUPLICATE_NODE_ID',
  DUPLICATE_EDGE_ID: 'DUPLICATE_EDGE_ID',
  NODE_NOT_FOUND: 'NODE_NOT_FOUND',
  EDGE_NOT_FOUND: 'EDGE_NOT_FOUND',
  INVALID_PATH: 'INVALID_PATH',
  PARSE_FAILED: 'PARSE_FAILED',
  INVALID_SCHEMA: 'INVALID_SCHEMA',
  INVALID_NODE_TYPE: 'INVALID_NODE_TYPE',
  INVALID_STATE: 'INVALID_STATE',
  DUPLICATE_USER: 'DUPLICATE_USER',
  USER_NOT_FOUND: 'USER_NOT_FOUND',
  NO_MAPPING: 'NO_MAPPING',
  EMPTY_JOURNEY: 'EMPTY_JOURNEY',
} as const;

export type JourneyErrorCode = (typeof JourneyErrorCode)[keyof typeof JourneyErrorCode];

/**
 * Error raised by journey domain services when invariants are violated.
 * Mapped to transport-specific errors by callers (e.g. ToolError in tools).
 *
 * @extends Error
 */
export class JourneyDomainError extends Error {
  readonly code: JourneyErrorCode;

  constructor(code: JourneyErrorCode, message: string) {
    super(message);
    this.name = "JourneyDomainError";
    this.code = code;
  }
}
