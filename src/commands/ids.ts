/**
 * Centralized command ID constants for the Construct extension.
 *
 * Prevents hardcoded string duplication across modules.
 * @module commands/ids
 */

/** Command to send a journey action to the chat and submit a prompt. */
export const SEND_JOURNEY_ACTION_CMD = 'construct.chat.sendJourneyAction';

/** Command to open the extensions panel scoped to a specific journey step. */
export const OPEN_EXTENSIONS_FOR_STEP_CMD = 'construct.extensions.openForStep';

/** Command to abort the currently running chat turn (used by the board Stop button). */
export const CANCEL_TURN_CMD = 'construct.chat.cancelTurn';

/**
 * Command to subscribe to the Hub's persistent execution SSE stream for a
 * given workflow ID.  Called by the board after a resume so that step lifecycle
 * events continue to update the board even though the chat SSE has closed.
 * Argument: workflowId (string).
 */
export const SUBSCRIBE_EXECUTION_STREAM_CMD = 'construct.execution.subscribeStream';
