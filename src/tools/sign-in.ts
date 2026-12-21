// ============================================================================
// Grimmory MCP Server — Sign-in status
// ============================================================================

import type { GrimmoryClient, SignInMethod, SignInStatus } from '../services/grimmory-client.js';
import type { SessionSource } from '../services/session-store.js';
import type { ResponseFormatter } from '../services/response-formatter.js';
import { GetSignInStatusInputSchema } from '../schemas/index.js';
import { GetSignInStatusOutputSchema } from '../schemas/output.js';
import { PERMISSION_LABELS } from '../permissions.js';
import { READ_ONLY, type ToolServer } from './common.js';

const METHODS: Record<SignInMethod, string> = {
  password: 'the password in GRIMMORY_PASSWORD',
  'password-file': 'the password in the file GRIMMORY_PASSWORD_FILE names',
  session: 'a session stored by the login command',
  proxy: "the proxy in front of Grimmory, with Grimmory's remote authentication",
  grant: "this client's sign-in on this server's sign-in page",
};

const SOURCES: Record<SessionSource, string> = {
  password: 'with a password',
  oidc: 'through single sign-on',
  'refresh-token': 'with a refresh token copied from the web app',
};

/** The status as markdown, for the user to read; also what the status command prints. */
export function describeSignInStatus(status: SignInStatus): string {
  const lines = ['# Sign-in to Grimmory', ''];
  if (status.problem !== undefined) {
    lines.push(
      `- **Settings:** wrong, so this server sends nothing to Grimmory: ${status.problem}`,
      "- **To do:** fix the settings in the MCP client's configuration and restart the server.",
    );
    return lines.join('\n');
  }
  lines.push(`- **Grimmory:** ${status.url}`);
  if (status.method) lines.push(`- **Signs in with:** ${METHODS[status.method]}`);
  if (status.session) {
    lines.push(`- **Stored session:** in ${status.session.file}; the login command signed in ${SOURCES[status.session.source]}`);
  }
  if (status.grant) {
    const { client, access, signedInWith, since, expires } = status.grant;
    lines.push(
      `- **Client:** ${client}`,
      `- **Allowed:** ${access === 'read' ? 'reading only' : 'reading and changes'}, within the account's permissions`,
      `- **Signed in on the sign-in page:** ${signedInWith === 'oidc' ? 'through single sign-on' : 'with a password'}, ${since}`,
      `- **Sign-in lasts:** until ${expires} unless the client uses it before then.`,
    );
  }
  if (status.username) lines.push(`- **Username in the settings:** ${status.username}`);
  if (status.signedInAs) {
    lines.push(`- **Signed in as:** ${status.signedInAs}`);
    if (status.accessTokenExpires) {
      lines.push(`- **Access token:** until ${status.accessTokenExpires}; this server renews it before then.`);
    }
    if (status.sessionExpires) lines.push(`- **Session:** ends ${status.sessionExpires} unless it is used before then.`);
  } else {
    lines.push('- **Signed in:** no');
  }
  if (status.account) {
    const { permissions, libraries } = status.account;
    const admin = permissions.includes(PERMISSION_LABELS.admin);
    lines.push(
      admin
        ? '- **Permissions:** all, as an admin'
        : `- **Permissions:** ${permissions.length > 0 ? permissions.join(', ') : 'none'}; tools that need others are left out.`,
      `- **Libraries:** ${admin ? 'all, as an admin' : libraries.length > 0 ? libraries.join(', ') : 'none'}`,
    );
  }
  if (status.last) {
    const what = status.last.what === 'refresh' ? 'Last renewal of the session' : 'Last sign-in';
    lines.push(
      status.last.ok
        ? `- **${what}:** worked, ${status.last.at}`
        : `- **${what}:** failed, ${status.last.at}: ${status.last.error ?? 'no reason given'}`,
    );
  }
  if (status.retryAfter) lines.push(`- **Next try:** not before ${status.retryAfter}, so that Grimmory does not block the account.`);
  lines.push(
    `- **Proxy headers sent:** ${status.proxyHeaders.length > 0 ? status.proxyHeaders.join(', ') : 'none'}`,
  );
  return lines.join('\n');
}

/** What describeSignInStatus advises, for the structured content. */
function signInNotes(status: SignInStatus): string[] {
  if (status.problem !== undefined) {
    return ["This server sends nothing to Grimmory until the settings in the MCP client's configuration are fixed and the server is restarted."];
  }
  const admin = status.account?.permissions.includes(PERMISSION_LABELS.admin);
  return [
    ...(status.account && !admin ? ['Tools that need permissions the account lacks are left out.'] : []),
    ...(status.accessTokenExpires ? ['This server renews the access token before it expires.'] : []),
    ...(status.retryAfter ? ['This server signs in again not before retryAfter, so that Grimmory does not block the account.'] : []),
  ];
}

export function registerSignInTools(server: ToolServer, client: GrimmoryClient, formatter: ResponseFormatter): void {
  server.registerTool(
    'grimmory_get_sign_in_status',
    {
      description:
        'How this server signs in to Grimmory and whether that works: the address, the method, the account, how ' +
        'long the session lasts, and why the last sign-in failed or the settings are wrong. Also the permissions ' +
        'and libraries of the account; this server leaves out the tools whose permission it lacks. Call it when ' +
        'other tools report a sign-in or settings problem, or a tool seems to be missing. Needs no Grimmory ' +
        'permission, and never shows a password or token.',
      inputSchema: GetSignInStatusInputSchema,
      outputSchema: GetSignInStatusOutputSchema,
      annotations: READ_ONLY,
    },
    async (args, ctx) => {
      const status = await client.signInStatus(ctx.mcpReq.signal);
      return formatter.format(status, args.response_format, {
        markdown: describeSignInStatus,
        extras: { notes: signInNotes(status), markdown: [] },
      });
    },
  );
}
