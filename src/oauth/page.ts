/**
 * The sign-in page of the authorization endpoint, and its error page: plain HTML with one stylesheet, no scripts and
 * nothing from elsewhere. The page names the client, says where its name comes from, shows prominently where the
 * browser goes afterwards, and says what the client will be able to do. The user signs in with a Grimmory password,
 * or with Grimmory's single sign-on, and chooses what the client may do: that is the consent.
 */

import { createHash } from 'node:crypto';
import type { OAuthClient } from './clients.js';

const STYLE = `
body{font:16px/1.5 system-ui,sans-serif;margin:0;background:#f4f4f5;color:#18181b}
main{max-width:30rem;margin:2rem auto;background:#fff;border-radius:.5rem;padding:1.5rem 2rem;box-shadow:0 1px 3px #0002}
h1{font-size:1.4rem;margin:0 0 1rem}
h2{font-size:1.05rem;margin:1.6rem 0 0}
.where{border:2px solid #b45309;background:#fffbeb;border-radius:.4rem;padding:.6rem .8rem;margin:1rem 0}
.where strong{font-size:1.15rem;word-break:break-all}
.error{border:2px solid #b91c1c;background:#fef2f2;border-radius:.4rem;padding:.6rem .8rem;margin:1rem 0}
.small{font-size:.9rem;color:#52525b}
label{display:block;margin-top:.8rem;font-weight:600}
input[type=text],input[type=password]{box-sizing:border-box;width:100%;padding:.5rem;font:inherit;border:1px solid #a1a1aa;border-radius:.3rem}
.buttons{display:flex;flex-wrap:wrap;gap:.5rem;margin-top:1.2rem}
button{font:inherit;padding:.5rem .9rem;border-radius:.3rem;border:1px solid #3f3f46;background:#fff;cursor:pointer}
button.allow{background:#1d4ed8;border-color:#1d4ed8;color:#fff}
`;

const STYLE_HASH = createHash('sha256').update(STYLE).digest('base64');

/** Escape text for HTML content and attribute values. */
export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/**
 * The headers of every page: no framing, no scripts, no caching, and no referrer to other sites. With `no-referrer`,
 * browsers would send the sign-in form with `Origin: null`, which the sign-in refuses.
 */
export function pageHeaders(formTargets: string[] = []): Record<string, string> {
  const formAction = formTargets.length > 0 ? `'self' ${formTargets.join(' ')}` : "'none'";
  return {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': `default-src 'none'; style-src 'sha256-${STYLE_HASH}'; form-action ${formAction}; frame-ancestors 'none'; base-uri 'none'`,
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'Cache-Control': 'no-store',
  };
}

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`;
}

export interface SignInPage {
  client: OAuthClient;
  redirectUri: string;
  /** The pending authorization, and the token that has to match the cookie. */
  request: string;
  csrf: string;
  /** What went wrong at the last try. */
  error?: string;
  username?: string;
  /** The server's own address, as the user should see it in the browser. */
  publicUrl: string;
  /** Whether the page takes Grimmory passwords. */
  passwords: boolean;
  /** Grimmory's identity provider, when Grimmory offers single sign-on: its name, and the host the browser goes to. */
  sso?: { name: string; host: string };
  /** Whether Grimmory has single sign-on on, but the server cannot use it just now. */
  ssoUnavailable?: boolean;
}

/** Where a client's name comes from, as the page says it. */
function nameSource(client: OAuthClient): string {
  if (client.source === 'registered') return 'This client named itself when it registered; nobody checked that name.';
  return `Its name comes from ${new URL(client.id).host}, which publishes it.`;
}

export function signInPage(view: SignInPage): string {
  const redirect = new URL(view.redirectUri);
  const hidden = `<input type="hidden" name="request" value="${escapeHtml(view.request)}">
<input type="hidden" name="csrf" value="${escapeHtml(view.csrf)}">`;
  const allow = `<div class="buttons">
<button type="submit" name="access" value="read" class="allow">Allow reading</button>
<button type="submit" name="access" value="read-write" class="allow">Allow reading and changes</button>
</div>`;
  const ways: string[] = [];
  if (view.passwords) {
    ways.push(`<h2>With your Grimmory password</h2>
<form method="post" action="authorize">
${hidden}
<label for="username">Grimmory username</label>
<input type="text" id="username" name="username" autocomplete="username" autocapitalize="none" spellcheck="false" value="${escapeHtml(view.username ?? '')}">
<label for="password">Password</label>
<input type="password" id="password" name="password" autocomplete="current-password">
${allow}
</form>`);
  }
  if (view.sso) {
    ways.push(`<h2>With ${escapeHtml(view.sso.name)}</h2>
<form method="post" action="authorize">
${hidden}
<input type="hidden" name="method" value="sso">
<p class="small">Your browser goes to ${escapeHtml(view.sso.host)} to sign in, and comes back here.</p>
${allow}
</form>`);
  }
  if (view.ssoUnavailable) ways.push(`<p class="small">Single sign-on is unavailable just now. The server's log says why.</p>`);
  if (!view.passwords && !view.sso && !view.ssoUnavailable) {
    ways.push(`<div class="error" role="alert">No one can sign in here just now: Grimmory has single sign-on off, and this server takes no passwords. Tell the server's admin.</div>`);
  }
  const footer = view.passwords ? ' It passes your password to Grimmory and keeps it nowhere.' : '';
  return page(
    'Sign in to Grimmory',
    `<h1>Sign in to Grimmory</h1>
<p><strong>${escapeHtml(view.client.name)}</strong> wants to use your Grimmory library.</p>
<p class="small">${escapeHtml(nameSource(view.client))}</p>
<div class="where">After you sign in, your browser goes to<br><strong>${escapeHtml(redirect.host)}</strong><br>Sign in only if you trust that address.</div>
<p class="small">With reading, the client reads your books, libraries, shelves, notes, reviews, reading status and statistics. With changes, it can also change metadata, covers, shelves, notes, reviews and reading status, delete some of them, and move and rename book files. It can never do more than your Grimmory account may do.</p>
${view.error ? `<div class="error" role="alert">${escapeHtml(view.error)}</div>` : ''}
${ways.join('\n')}
<form method="post" action="authorize">
${hidden}
<div class="buttons">
<button type="submit" name="access" value="deny">Cancel</button>
</div>
</form>
<p class="small">This page belongs to grimmory-mcp at ${escapeHtml(view.publicUrl)}.${footer}</p>`,
  );
}

export function errorPage(title: string, message: string): string {
  return page(title, `<h1>${escapeHtml(title)}</h1>\n<div class="error" role="alert">${escapeHtml(message)}</div>`);
}
