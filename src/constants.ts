/**
 * Grimmory MCP Server - Constants
 */

/** Maximum characters for text responses (MCP tool results) */
export const CHARACTER_LIMIT = 25000;

/** Default page size for paginated API requests */
export const DEFAULT_PAGE_SIZE = 20;

/** Maximum page size Grimmory accepts on its browse endpoints */
export const MAX_PAGE_SIZE = 100;

/** Base path for the Grimmory API */
export const API_BASE_PATH = '/api/v1';

/** The Grimmory versions this server is tested with, oldest first; the integration tests pin the newest. */
export const TESTED_GRIMMORY_VERSIONS = ['3.6.0', '3.7.0'] as const;

/** The tested versions as text, such as "v3.6.0 and v3.7.0". */
export const TESTED_GRIMMORY = TESTED_GRIMMORY_VERSIONS.map((version) => `v${version}`)
  .join(', ')
  .replace(/, (?=[^,]*$)/, ' and ');

/** Default timeout of one ordinary request (GRIMMORY_TIMEOUT_MS) */
export const DEFAULT_TIMEOUT_MS = 30_000;

/** Default timeout of event streams and other long requests (GRIMMORY_LONG_TIMEOUT_MS) */
export const DEFAULT_LONG_TIMEOUT_MS = 50_000;

/** The longest delay Node.js timers accept, about 24.8 days; longer ones fire at once. */
export const MAX_TIMEOUT_MS = 2_147_483_647;

/**
 * How long the server waits after Grimmory refused a sign-in before it tries again. Grimmory locks the account
 * and the address for 15 minutes after five failed sign-ins within 15 minutes.
 */
export const SIGN_IN_RETRY_MS = 15 * 60_000;

/** After Grimmory refuses a request with 403, the account's permissions are read again, at most this often. */
export const ACCOUNT_REREAD_MS = 60_000;

/** Array caps for tool inputs */
export const MAX_IDS_READ = 100;
export const MAX_IDS_WRITE = 50;
/** Writes that make Grimmory call outside services or move files */
export const MAX_IDS_EXTERNAL_WRITE = 25;
/** Writes that Grimmory works through in the background, sent in one request: the most its books/batch reads */
export const MAX_IDS_BACKGROUND = 500;
/** Books whose files one request asks Grimmory to move: it moves them one after another before it answers */
export const MOVE_BATCH_SIZE = 10;
/** Books of a library whose files one call of grimmory_move_files moves; the next call takes the rest */
export const MAX_LIBRARY_MOVES = 500;
/** Moves, folders and books that a preview or report of grimmory_move_files lists one by one; it counts the rest */
export const MOVE_LIST_LIMIT = 50;
/** Loops the MCP server runs itself, one request per item */
export const MAX_ITEMS_LOOP = 10;
/** Facets of one book search */
export const MAX_FACETS = 20;

/** Writes to more books or authors than this answer first with a preview and a token; see src/confirmation.ts. */
export const CONFIRM_ABOVE = 10;
/** How long such a token is valid. */
export const CONFIRM_TTL_MS = 10 * 60_000;

/** Grimmory caches recommendations with the first limit asked for, so always ask for the maximum */
export const RECOMMENDATION_LIMIT = 25;

/** Environment variable that leaves only the tools that change nothing */
export const READ_ONLY_ENV = 'GRIMMORY_MCP_READ_ONLY';

/** Environment variable that turns tools off by name */
export const DISABLE_TOOLS_ENV = 'GRIMMORY_MCP_DISABLE_TOOLS';

/** Environment variable that once turned on opt-in tools; read only to say that it has no effect any more */
export const ENABLE_TOOLS_ENV = 'GRIMMORY_MCP_ENABLE_TOOLS';
