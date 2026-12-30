# Grimmory MCP Server

A [Model Context Protocol (MCP)](https://modelcontextprotocol.io) server for [Grimmory](https://github.com/grimmory-tools/grimmory), the self-hosted book library. It lets AI assistants such as Claude read and manage a Grimmory library through 70 tools.

This project started as a fork of [bannert1337/grimmory-mcp](https://github.com/bannert1337/grimmory-mcp), the original server by bannert1337, and is developed here as a project of its own.

Tested with **Grimmory v3.6.0 and v3.7.0**.

## Features

- **70 tools** for books, libraries, shelves, authors, reading status, notes, reviews, metadata, metadata fetch jobs, covers, file moves, sidecar files and statistics
- **Five skills** that tell the assistant how to use the tools together, for clients that load skills from MCP servers. See [Skills](#skills)
- **Write tools are marked as such**, so clients that honour MCP tool annotations can ask before each change. Turn them all off with one setting, or single tools by name
- **Checks before risky changes**: a change to many books first shows what it would change and waits for a confirmation, and the server refuses metadata changes that would make Grimmory move one book's file onto another's. See [Safety](#safety)
- **Signs in with a session you store once in a terminal**, also through Grimmory's single sign-on, so that no password sits in the client's configuration; or with username and password, or through the proxy in front of Grimmory. Renews the session on its own. Starts even when the sign-in fails, and says why in every tool's answer
- **Structured content**: each result is an object of the shape its tool's output schema declares, with a text that holds the same data as JSON or, on request, a Markdown summary, both kept within a size limit
- **Progress** for clients that ask for it, from tools that go through books, authors or ISBNs one at a time and from those that wait on Grimmory's searches and matches
- **Local or remote**: MCP clients such as Claude Code and Claude Desktop start the server themselves, over stdio. Over HTTP, it serves clients on other computers that have a token, and clients such as claude.ai, whose users sign in with OAuth and then act as their own Grimmory accounts. Speaks MCP protocol version 2026-07-28 as well as the earlier 2024 and 2025 versions
- **A Docker image** for amd64 and arm64, as an alternative to Node.js

## Requirements

- Node.js 24 or later, or Docker
- A Grimmory account for the server, made for the assistant, with only the permissions it needs (see [Permissions](#permissions)). Where every client signs in with OAuth, each user signs in with their own account, and the server needs none.

## Choosing a setup

Where your MCP client runs decides how it reaches the server:

| Client | How it reaches the server | Steps |
|---|---|---|
| Claude Code, Claude Desktop or another MCP client, on a computer that reaches Grimmory | It starts the server itself, over stdio | [Installation](#installation), [Signing in to Grimmory](#signing-in-to-grimmory), [Adding the server to a client](#adding-the-server-to-a-client) |
| Clients on other computers, and agents in containers next to Grimmory | Over HTTP, with a token | [Installation](#installation), [Signing in to Grimmory](#signing-in-to-grimmory), [Over HTTP](#over-http) |
| claude.ai, and connectors added in Claude Desktop | Over HTTP at an https address, where each user signs in with OAuth | [Installation](#installation), [Over HTTP](#over-http), [Signing in with OAuth](#signing-in-with-oauth) |

## Installation

### From npm

There is nothing to install first: `npx`, which comes with Node.js, downloads the server from npm and starts it. This lists its commands:

```bash
npx -y grimmory-mcp help
```

`npx` asks npm for the newest version at every start. When it cannot reach npm, it tries for more than a minute before it starts the version it has, and an MCP client may give up before that. To start the server without asking npm, install it with `npm install -g grimmory-mcp`, and use `grimmory-mcp` wherever this README says `npx -y grimmory-mcp`. The same command updates it.

### Docker image

Instead of Node.js, you can run the server in a container. The image `ghcr.io/xiidoz/grimmory-mcp` is built for amd64 and arm64. Its tag `latest` is the newest release, a tag such as `1.0.0` stays with one release, and `edge` follows `main`. The image takes the same commands, such as `docker run --rm ghcr.io/xiidoz/grimmory-mcp:latest help`, and runs them as user 1000. Docker pulls the image the first time it runs.

The container keeps the session that `login` stores, and the grants of OAuth clients, in `/config`. Mount a volume there, such as the named volume `grimmory-mcp` in the examples, so that they outlast the container. A named volume works as it is; a folder of the host has to be writable by user 1000.

Inside the container, `localhost` is the container itself. If Grimmory runs on the same computer, use `http://host.docker.internal:<port>` with Docker Desktop. On Linux, add `--network host` to the `docker run` options, before the image name (in a client's JSON: `"--network", "host"` after `"run"`).

To build the image yourself, clone the repository, build the image in the clone, and use `grimmory-mcp` in place of `ghcr.io/xiidoz/grimmory-mcp:latest`:

```bash
docker build -t grimmory-mcp .
```

The build needs BuildKit, Docker's default builder since Docker Engine 23 (with the buildx plugin, which Docker Desktop and Docker's own packages include). If the build stops with "failed to parse platform", BuildKit is off.

### From source

To run the server as it is on `main`, or to change it, build it in a clone:

```bash
git clone https://github.com/xiidoz/grimmory-mcp.git
cd grimmory-mcp
npm ci
npm run build
```

Then use `node /absolute/path/to/grimmory-mcp/dist/index.js` wherever this README says `npx -y grimmory-mcp`. In a client's JSON, that is `"command": "node"` with the path in `args`; on Windows, write the path with forward slashes or doubled backslashes, for example `C:/tools/grimmory-mcp/dist/index.js`.

## Signing in to Grimmory

The server signs in to Grimmory as one account, with the first of these that it has:

1. `GRIMMORY_PASSWORD` or `GRIMMORY_PASSWORD_FILE`, with `GRIMMORY_USERNAME`. Set one of the two, not both.
2. A session that the `login` command stored for `GRIMMORY_URL`; see [Signing in once](#signing-in-once). With `GRIMMORY_USERNAME`, it has to be that account's.
3. The proxy in front of Grimmory, where Grimmory's remote authentication is on; see [A proxy in front of Grimmory](#a-proxy-in-front-of-grimmory).

A password sits in the MCP client's configuration file, or in the environment of a server over HTTP. Keep it private, or sign in once with `login`, so that no password needs to be there.

The server signs in to Grimmory when it starts. If a setting is wrong or the sign-in fails, it starts anyway and logs why on stderr: every tool then answers with the reason, and `grimmory_get_sign_in_status` shows how the server signs in and what went wrong. Fix a wrong setting in the client's configuration and restart the server. A sign-in that failed for another reason is tried again with the next tool call, but after a refused password not for 15 minutes, so that Grimmory does not block the account.

### Signing in once

The server's `login` command signs in to Grimmory in a terminal and stores the session. The server then signs in with it, so the client's configuration needs only `GRIMMORY_URL`. Run it where the server runs, with the same `GRIMMORY_URL`:

```bash
GRIMMORY_URL=https://books.example.org npx -y grimmory-mcp login
```

In PowerShell, set the address first with `$env:GRIMMORY_URL = 'https://books.example.org'`. Without `GRIMMORY_URL`, `login` asks for it. It asks for the username and the password, which it does not show, and keeps no password.

- **Where.** `session.json` in `%APPDATA%\grimmory-mcp\` on Windows, `~/Library/Application Support/grimmory-mcp/` on macOS, and `$XDG_CONFIG_HOME/grimmory-mcp/` (by default `~/.config/grimmory-mcp/`) on Linux, readable only by you. `GRIMMORY_MCP_SESSION_FILE` sets another path, for the commands and the server alike. The file holds a session per Grimmory address and account.
- **How long.** Grimmory's session lasts 30 days, and the server renews it whenever it uses it, so it ends only after 30 days without use, or when the account signs out everywhere. Then the tools say to run `login` again. Several server processes can share the session.
- **Single sign-on.** For an account that signs in through single sign-on (OIDC), see [Single sign-on](#single-sign-on).
- **Proxies.** `login --header "Name: value"`, repeatable, sends a header for a proxy in front of Grimmory and stores it with the session, so that the server sends it too.
- **`status`** shows how the server signs in and whether that works, as `grimmory_get_sign_in_status` does.
- **`logout`** deletes the stored session. Its refresh token stays valid at Grimmory until it runs out, but nothing holds it any more. `logout --everywhere` first signs the account out at Grimmory, which ends every session of the account: the web app's and other programs' too. Grimmory has no way to end only one.

In Docker, run `login` with `-it`, since it asks questions, and keep the session in the volume at `/config`:

```bash
docker run -it --rm -v grimmory-mcp:/config -e GRIMMORY_URL=https://books.example.org ghcr.io/xiidoz/grimmory-mcp:latest login
```

`logout` and `status` run the same way. With several accounts on one Grimmory, set `GRIMMORY_USERNAME` for `logout` and for the server, to choose the account. `help` lists the commands. Each exits with 0 on success and 1 on failure.

### Single sign-on

`login --sso` signs in through the identity provider that Grimmory's web app uses (OIDC). It opens the provider's sign-in page in the browser, and prints its address too, for a browser that does not open or runs on another computer. The provider then sends the browser back to `http://127.0.0.1:53640/oauth2-callback`, where `login` waits. If the browser cannot reach that address, because it runs on another computer, it shows an error page: copy the address it ended on, and paste it into `login`. Finish within 5 minutes, after which Grimmory forgets the sign-in.

Two settings, made once by whoever runs them:

- **The provider** has to allow `http://127.0.0.1:53640/oauth2-callback` as a redirect address for Grimmory's client, next to Grimmory's own. Until it does, it shows an error about the redirect address instead of its sign-in page.
- **Grimmory's `ALLOWED_ORIGINS`** has to be `*`, its default, or list `http://127.0.0.1:53640`.

`--port` sets another port, for example if 53640 is in use or reserved by Windows; the provider has to allow the address with that port, and `ALLOWED_ORIGINS` to list its origin. `--no-browser` only prints the address.

In Docker, publish the port that the provider sends the browser back to, on `127.0.0.1` only, and open the address that `login` prints, since no browser runs in the container: `docker run -it --rm -p 127.0.0.1:53640:53640 -v grimmory-mcp:/config -e GRIMMORY_URL=https://books.example.org ghcr.io/xiidoz/grimmory-mcp:latest login --sso`.

Grimmory v3.6.0 and v3.7.0 accept a sign-in that comes back to a program on the user's computer, but do not document it, so a later version may refuse it. Without the redirect address at the provider, or if Grimmory refuses, `login --refresh-token` signs in with the web app's session instead:

1. Sign in to Grimmory's web app in a private browser window.
2. Open the browser's developer tools, and copy the value of `refreshToken_Internal` from the site's local storage.
3. Close the window without signing out, and paste the value when `login` asks for it.

Grimmory accepts each refresh token once, so the web app in that window is signed out at its next renewal. A token is accepted only from 2 minutes after it was issued: `login` waits until then.

### A proxy in front of Grimmory

Some proxies in front of Grimmory, such as an access gateway, let a request through only with credentials of their own. `GRIMMORY_HEADERS` sends headers with every request to Grimmory, sign-in included: one per line, `Name: value`, as `curl -H` takes them. Put them in a file and use `GRIMMORY_HEADERS_FILE` to keep them out of the client's configuration. The server refuses `Authorization`, which carries Grimmory's own token, and the headers it sets itself: `Host`, `Origin`, `Content-Type` and `Content-Length`. It shows the names of the headers it sends, never their values.

Where Grimmory's remote authentication is on (`REMOTE_AUTH_ENABLED=true` in Grimmory's environment), the proxy names the user, and Grimmory signs in whoever it names. Leave out the password then: the server asks Grimmory's public settings whether remote authentication is on, and signs in by the proxy if it is. A password, if set, is used instead.

What the proxies' documentation says about programs:

- **Cloudflare Access**: a service token in `CF-Access-Client-Id` and `CF-Access-Client-Secret`. It identifies the token, not a user, so set the password too.
- **Authelia**: `Proxy-Authorization: Basic …`, with the user's name and password in Base64, once Authelia's `HeaderProxyAuthorization` strategy is switched on. Authelia then names the user in `Remote-User`, so with remote authentication on, no Grimmory password is needed.
- **Tailscale Serve** needs no header: it names the user of the device in `Tailscale-User-Login`, which Grimmory's `REMOTE_AUTH_HEADER_USER` can point to.
- **authentik** and **oauth2-proxy** take a program's credentials only in `Authorization`, which Grimmory's own token needs, so this server cannot pass them.

## Adding the server to a client

The client starts the server and hands it the settings, which [Settings](#settings) lists. The examples sign in with the session that `login` stored, so they need only `GRIMMORY_URL`. To sign in with a password instead, add `GRIMMORY_USERNAME` and `GRIMMORY_PASSWORD`.

### Claude Code

```bash
claude mcp add grimmory --scope user \
  --env GRIMMORY_URL=https://books.example.org \
  -- npx -y grimmory-mcp
```

With a password, add `--env GRIMMORY_USERNAME=reader --env GRIMMORY_PASSWORD='your password'` before the `--`. The name `grimmory` comes first, because `--env` takes every value up to the `--`. In PowerShell, put the command on one line, or end each line with a backtick (`` ` ``) instead of a backslash. If you installed Claude Code with npm, also write the double dash as `'--'`: PowerShell drops a bare `--` when it runs npm's wrapper script.

To turn tools off, add for example `--env GRIMMORY_MCP_READ_ONLY=true` or `--env GRIMMORY_MCP_DISABLE_TOOLS=delete_authors,delete_note` before the `--`. Check the server with `claude mcp list`, or with `/mcp` in a session.

### Claude Desktop and other MCP clients

Clients that read a JSON configuration take an entry like this one. For Claude Desktop, the file is `claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/`, Windows: `%APPDATA%\Claude\`).

```json
{
  "mcpServers": {
    "grimmory": {
      "command": "npx",
      "args": ["-y", "grimmory-mcp"],
      "env": {
        "GRIMMORY_URL": "https://books.example.org"
      }
    }
  }
}
```

With a password, add `"GRIMMORY_USERNAME": "reader"` and `"GRIMMORY_PASSWORD": "your password"` to `env`.

### With Docker

The client starts the container itself, with `-i` so that it can talk to the server over stdin and stdout. Never add `-t` (or `-it`): the client's stdin is a pipe, not a terminal, so Docker would refuse to start the container. Give it the volume that holds the session:

```json
{
  "mcpServers": {
    "grimmory": {
      "command": "docker",
      "args": ["run", "-i", "--rm", "-v", "grimmory-mcp:/config", "-e", "GRIMMORY_URL", "ghcr.io/xiidoz/grimmory-mcp:latest"],
      "env": {
        "GRIMMORY_URL": "https://books.example.org"
      }
    }
  }
}
```

`-e NAME` without a value hands the container the variable from the client's `env`. So with a password, add `"-e", "GRIMMORY_USERNAME", "-e", "GRIMMORY_PASSWORD"` to the arguments and the two values to `env`: the password then does not appear in the command line. Further variables, such as `GRIMMORY_MCP_READ_ONLY`, need both too.

With Claude Code, replace `-- npx -y grimmory-mcp` at the end of the `claude mcp add` command above with `-- docker run -i --rm -v grimmory-mcp:/config -e GRIMMORY_URL ghcr.io/xiidoz/grimmory-mcp:latest`.

A file named in `GRIMMORY_PASSWORD_FILE` or `GRIMMORY_HEADERS_FILE` has to be inside the container: mount it, for example with `-v /path/to/password:/run/secrets/grimmory-password:ro`, and set `GRIMMORY_PASSWORD_FILE` to `/run/secrets/grimmory-password`. The server runs as user 1000, which must be able to read the file.

## Over HTTP

`http` serves MCP over Streamable HTTP at `/mcp`, for clients that do not start the server themselves: Claude Code on another computer, or agents in containers next to Grimmory. Every request needs a token, and every client that has it acts as the Grimmory account the server signs in with (see [Signing in to Grimmory](#signing-in-to-grimmory)). Clients that sign in with OAuth, such as claude.ai, act as the account their user signs in with instead; see [Signing in with OAuth](#signing-in-with-oauth).

Make a token, and start the server with it:

```bash
npx -y grimmory-mcp token
GRIMMORY_URL=https://books.example.org GRIMMORY_MCP_HTTP_TOKEN=<token> npx -y grimmory-mcp http
```

| Variable | Meaning |
|---|---|
| `GRIMMORY_MCP_HTTP_TOKEN` | The token that clients send as `Authorization: Bearer <token>`, of at least 32 characters. `token` prints a new one. Without it, `http` does not start, unless OAuth is on. |
| `GRIMMORY_MCP_HTTP_TOKEN_FILE` | A file that holds the token, such as a Docker secret, in place of `GRIMMORY_MCP_HTTP_TOKEN`. |
| `GRIMMORY_MCP_HTTP_HOST` | The address the server listens on. Default `127.0.0.1`, so that only this computer reaches it. The Docker image sets `0.0.0.0`. |
| `GRIMMORY_MCP_HTTP_PORT` | Default `6061`. |
| `GRIMMORY_MCP_HTTP_ORIGINS` | The origins of browser-based clients, such as the MCP Inspector at `http://localhost:6274`, separated by commas. A request from a browser page whose origin is not listed gets 403. Clients that are not browsers send no origin. |

The other settings work as over stdio: the sign-in, `GRIMMORY_MCP_READ_ONLY` and `GRIMMORY_MCP_DISABLE_TOOLS`. Since everyone with the token gets the account's tools, consider an account with few permissions, or `GRIMMORY_MCP_READ_ONLY=true`. A wrong Grimmory setting or a refused sign-in does not stop the server, as over stdio, but a missing or short token does: it exits with 1 and says why.

**Clients.** With Claude Code:

```bash
claude mcp add --transport http grimmory http://127.0.0.1:6061/mcp --header "Authorization: Bearer <token>"
```

Other clients that take a URL and headers, such as VS Code and Cursor, take the same address and header. claude.ai and the connectors of Claude Desktop send no header of their own: they sign in with OAuth, which needs [Signing in with OAuth](#signing-in-with-oauth). The server serves clients of MCP 2026-07-28, and those of 2025 without sessions: it answers GET and DELETE on `/mcp` with 405. When the account's permissions change, clients of 2026-07-28 that listen for changes hear that the tools changed; others see it at their next `tools/list`.

**Docker.** Publish the port on `127.0.0.1` only. Here the server signs in with the session that `login` stored in the volume (see [Signing in once](#signing-in-once)), and takes the token from the shell's `GRIMMORY_MCP_HTTP_TOKEN`:

```bash
docker run -d --name grimmory-mcp -p 127.0.0.1:6061:6061 -v grimmory-mcp:/config \
  -e GRIMMORY_URL=https://books.example.org -e GRIMMORY_MCP_HTTP_TOKEN \
  ghcr.io/xiidoz/grimmory-mcp:latest http
```

With Docker Compose, next to Grimmory's service `grimmory`, the server reaches Grimmory by that name, and the password and the token are Docker secrets, which user 1000 must be able to read:

```yaml
services:
  grimmory-mcp:
    image: ghcr.io/xiidoz/grimmory-mcp:latest
    command: http
    environment:
      GRIMMORY_URL: http://grimmory:6060
      GRIMMORY_USERNAME: assistant
      GRIMMORY_PASSWORD_FILE: /run/secrets/grimmory-password
      GRIMMORY_MCP_HTTP_TOKEN_FILE: /run/secrets/grimmory-mcp-token
    secrets: [grimmory-password, grimmory-mcp-token]
    ports: ["127.0.0.1:6061:6061"]
    healthcheck:
      test: ["CMD", "wget", "-q", "-O", "/dev/null", "http://127.0.0.1:6061/health"]
      interval: 30s
secrets:
  grimmory-password:
    file: ./grimmory-password
  grimmory-mcp-token:
    file: ./grimmory-mcp-token
```

`GET /health` answers 200 without a token; it says nothing about Grimmory. The image itself has no health check, since it serves stdio too. On SIGTERM, as `docker stop` sends it, the server accepts no more requests and gives running ones 5 seconds.

**Behind a reverse proxy.** The server speaks plain HTTP. Beyond the computer it runs on, put a reverse proxy with TLS in front of it: without TLS, anyone on the way can read the token. Grimmory uses no path under `/mcp`, so the proxy can serve the server at `/mcp` on Grimmory's own address, such as `https://grimmory.example.com/mcp`. It passes the path on as it is. With nginx:

```nginx
location /mcp {
    proxy_pass http://grimmory-mcp:6061;
}
```

Streamed answers carry `X-Accel-Buffering: no` and a keep-alive comment every 15 seconds, so nginx neither holds them back nor ends them after its 60-second timeout, and needs no further settings. The server does not check the `Host` header, which a proxy may set to its own name. It logs each refused request with its reason and the client's address, never with the token; behind a proxy, that address is the proxy's.

### Signing in with OAuth

With `GRIMMORY_MCP_PUBLIC_URL`, `http` also signs clients in with OAuth, as claude.ai, the connectors of Claude Desktop and other clients that send no header of their own expect. When you add the server to such a client, your browser opens the server's sign-in page. There you sign in with your Grimmory username and password, or with Grimmory's single sign-on, and choose whether the client may only read or also make changes. The client then acts as your account, with its permissions and libraries, not as the account the server signs in with. Each client's sign-in is a grant, which lasts until it lapses, the client revokes it, or you end it.

```bash
GRIMMORY_URL=https://books.example.org GRIMMORY_MCP_PUBLIC_URL=https://grimmory.example.com npx -y grimmory-mcp http
```

| Variable | Meaning |
|---|---|
| `GRIMMORY_MCP_PUBLIC_URL` | The https address where clients reach the server, without a path, such as `https://grimmory.example.com`; MCP is at `/mcp` below it. Turns OAuth on. |
| `GRIMMORY_MCP_ALLOWED_USERS` | The Grimmory usernames that may sign in, separated by commas; case does not matter. Without it, every account of your Grimmory may. |
| `GRIMMORY_MCP_TRUSTED_PROXIES` | The addresses or networks of reverse proxies in front of the server, such as `172.18.0.0/16`, separated by commas. From these, the server takes a visitor's address from `X-Forwarded-For`, for the limit on failed sign-ins and for its log. Without it, all visitors share the proxy's address. |
| `GRIMMORY_MCP_PASSWORD_SIGN_IN` | `false` takes passwords off the sign-in page, which then offers only single sign-on. Default `true`. |
| `GRIMMORY_MCP_GRANTS_FILE` | Where the server keeps grants and the clients that registered. Default `grants.json` next to the session file; in the Docker image `/config/grants.json`. |

With OAuth on, `GRIMMORY_MCP_HTTP_TOKEN` is optional. Without it, the server has no account of its own and signs in to nothing at start: only clients that signed in with OAuth get in. With it, clients that send the token act as the server's account, as before, next to the OAuth clients.

**The reverse proxy.** OAuth needs https. Clients find out how to sign in at two addresses outside `/mcp`, which Grimmory does not use: pass `/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-authorization-server/mcp` to the server too. With nginx, which also has to pass the visitor's address on:

```nginx
location /mcp {
    proxy_pass http://grimmory-mcp:6061;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
location ~ ^/\.well-known/oauth-(protected-resource|authorization-server)/mcp$ {
    proxy_pass http://grimmory-mcp:6061;
}
```

**Adding the server to a client.** In claude.ai, add a custom connector with the address `https://grimmory.example.com/mcp`; Claude Desktop takes its connectors from there. In Claude Code, `claude mcp add --transport http grimmory https://grimmory.example.com/mcp`, then sign in with `/mcp`. The sign-in page names the client and, prominently, the address your browser goes to afterwards; sign in only for a client you are adding yourself. "Allow reading" gives the client the reading tools only, as `GRIMMORY_MCP_READ_ONLY=true` does; "Allow reading and changes" gives it every tool that the account's permissions allow. `GRIMMORY_MCP_READ_ONLY` and `GRIMMORY_MCP_DISABLE_TOOLS` apply to every client too.

**Single sign-on.** When Grimmory has single sign-on (OIDC) on, the sign-in page offers it next to passwords, under the provider's name. Once you chose what the client may do, your browser goes to the provider, which sends it back to `https://grimmory.example.com/mcp/oauth2-callback`. Two settings outside the server make that work:

- At the provider, add that address to the redirect addresses of Grimmory's client, next to Grimmory's own `/oauth2-callback`.
- Grimmory takes the provider's answer only from the server's address: its `ALLOWED_ORIGINS` has to list `https://grimmory.example.com`, unless it is `*`, its default.

The provider may skip its own consent page for Grimmory's client; the server's page, where you chose, is then the only one. Grimmory's settings for single sign-on apply as in its web app, such as which accounts it creates. Where everyone signs in with single sign-on, `GRIMMORY_MCP_PASSWORD_SIGN_IN=false` takes passwords off the page, so that no one can try passwords through it.

**Failed sign-ins.** Anyone who reaches the page can try passwords of your Grimmory accounts there, as on Grimmory's own sign-in page. After 3 failed sign-ins from one address within 15 minutes, the page asks Grimmory no more for that address until they are older than 15 minutes. Grimmory itself refuses an address or a username for 15 minutes after 5 failures; the page then says so, and single sign-on keeps working. Name the accounts that need the server in `GRIMMORY_MCP_ALLOWED_USERS`, and set `GRIMMORY_MCP_TRUSTED_PROXIES`, so that one visitor's failures do not lock out everyone behind the proxy.

**How long a sign-in lasts.** A client gets an access token for an hour, and a refresh token that it exchanges for new tokens; each exchange renews the Grimmory session that the server holds for the grant. A grant that its client does not use for 30 days lapses. When the account signs out everywhere in Grimmory, as `logout --everywhere` does, Grimmory refuses to renew the grant's session, and the grant ends within about an hour.

**Grants.** `grants` lists every grant: its ID, its client, the account, what it may do and how long it lasts. `grants revoke <id>` ends one, and the client has to sign in again; a running server notices within 30 seconds. In Docker, run them in the running container, for example `docker exec grimmory-mcp node /app/dist/index.js grants`, and keep `/config`, where the grants file lies, in a volume: otherwise every client has to sign in again when the container is replaced. The grants file holds the Grimmory session of every grant, so the server makes it readable by its own user only. One server process serves one grants file: a second one that finds it in use does not start.

## Settings

The server and its commands read these environment variables, which the MCP client, the shell or Docker sets. Those of `http` are in [Over HTTP](#over-http) and [Signing in with OAuth](#signing-in-with-oauth).

| Variable | Required | Meaning |
|---|---|---|
| `GRIMMORY_URL` | yes | Address of your Grimmory, for example `https://books.example.org`. A trailing `/api/v1` is ignored. |
| `GRIMMORY_USERNAME` | with a password | Your Grimmory **username**. Grimmory does not sign in with the e-mail address. |
| `GRIMMORY_PASSWORD` | see [Signing in](#signing-in-to-grimmory) | The account's password. |
| `GRIMMORY_PASSWORD_FILE` | see [Signing in](#signing-in-to-grimmory) | A file that holds the password, such as a Docker secret, in place of `GRIMMORY_PASSWORD`. A line break at its end is not part of the password. |
| `GRIMMORY_HEADERS` | no | Headers for a proxy in front of Grimmory, one per line as `Name: value`. See [A proxy in front of Grimmory](#a-proxy-in-front-of-grimmory). |
| `GRIMMORY_HEADERS_FILE` | no | A file that holds these headers, in place of `GRIMMORY_HEADERS`. |
| `GRIMMORY_MCP_SESSION_FILE` | no | Where the `login` command keeps sessions. See [Signing in once](#signing-in-once). |
| `GRIMMORY_MCP_SSO_LISTEN_ADDRESS` | no | The address `login --sso` listens on for the provider's answer. Default `127.0.0.1`. The Docker image sets `0.0.0.0`, since a published port does not reach a container's own `127.0.0.1`. |
| `GRIMMORY_EMAIL` | no | Old name of `GRIMMORY_USERNAME`; still read, but set it to the username. |
| `GRIMMORY_TIMEOUT_MS` | no | How long to wait for Grimmory, in milliseconds. Default `30000`. |
| `GRIMMORY_LONG_TIMEOUT_MS` | no | Limit for slow calls such as provider searches and library-wide jobs. Default `50000`. |
| `TZ` | no | Time zone in which `grimmory_get_reading_activity` counts days and hours, for example `Europe/Berlin`, unless a call names another. Default: the computer's own; in Docker, UTC. |
| `GRIMMORY_MCP_READ_ONLY` | no | `true` turns off every tool that changes something, so that only reading tools remain. Default `false`. See [Turning tools off](#turning-tools-off). |
| `GRIMMORY_MCP_DISABLE_TOOLS` | no | Tools to turn off, separated by commas, for example `delete_authors,delete_note`. The `grimmory_` prefix is optional. See [Turning tools off](#turning-tools-off). |

## Permissions

What an account may do is set in Grimmory under user management. After signing in, the server reads the account's permissions and offers only the tools they allow; the others are missing from the tool list and cannot be called, like tools that are turned off. When an admin changes the permissions, the tool list follows the next time the server renews its session, every two hours while it is used, or right after Grimmory refuses a request. MCP clients that ignore changes of the tool list show them once they connect again. If Grimmory does not report the permissions, every tool stays on, and Grimmory refuses what the account may not do. `get_sign_in_status` shows the permissions and libraries of the account. Admins have every permission.

| Grimmory permission | Tools it unlocks |
|---|---|
| none (any account) | `get_sign_in_status`; every reading tool for books, libraries, shelves, authors, notes, reviews, the notebook, similar books, file metadata, ComicInfo, lock names, metadata providers and sidecar files; `preview_file_moves` and `find_path_collisions`; your own read status, rating and progress; your own notes |
| Edit Single Metadata | `update_author`, `search_author_metadata`, `match_author`, `quick_match_author`, `unmatch_authors`, `auto_match_authors`, `search_author_photos`, `set_author_photo_url`, `refresh_reviews`, `delete_review`, `delete_all_book_reviews`, `update_book_metadata`, `toggle_field_locks`, `prospective_metadata`, `get_metadata_fetch`, `review_metadata_fetch`, `set_cover`, `export_sidecar`, `import_sidecar`, `bulk_export_sidecar`, `bulk_import_sidecar` |
| Access Bulk Metadata Editor | `bulk_edit_metadata`, `consolidate_metadata`, `delete_metadata_values` |
| Bulk Lock/Unlock Metadata | `toggle_all_locks` |
| Bulk Regenerate Cover | `regenerate_covers` |
| Access Task Manager | `start_metadata_fetch`, `cancel_metadata_fetch` |
| Manage Library | `lookup_isbn`, `batch_isbn_lookup`, `find_duplicates` |
| Manage Library and Move/Organize Files | `move_files` |
| Delete Books | `delete_authors` |
| View User Reading Statistics | `get_stats`, `get_reading_activity`, `list_series` |
| View Library Statistics | `get_library_stats` |
| Full Administrator Access | `recalculate_match_scores` |

All tool names start with `grimmory_`, left out here. Accounts that are not admins see only the libraries assigned to them.

## Turning tools off

Every tool is on. Whether you are asked before a call is up to your MCP client: Claude Code, for example, asks before it runs an MCP tool you have not allowed. Every write tool is marked as one (`readOnlyHint: false`, and `destructiveHint: true` when it replaces or deletes data), so clients can ask before writes and let reads through. Most clients also let you allow or block single tools.

To keep tools from the assistant altogether, turn them off in the server. A tool that is off is missing from the tool list and cannot be called.

- `GRIMMORY_MCP_READ_ONLY=true` turns off every tool that changes something in Grimmory or writes files. The assistant can then only read. `list_reviews` is off too, because Grimmory may download and store reviews when asked for those of a book that has none.
- `GRIMMORY_MCP_DISABLE_TOOLS` turns off the tools it names, for example `delete_authors,delete_metadata_values`.

At start, the server logs on stderr how many tools it turned off, and which names in `GRIMMORY_MCP_DISABLE_TOOLS` it did not know. `GRIMMORY_MCP_ENABLE_TOOLS`, which turned on opt-in tools before every tool was on, has no effect any more; the server says so at start.

## Safety

What these notes say Grimmory does holds for the versions the server is tested with.

- **Large changes.** A change to more than 10 books or authors (`bulk_edit_metadata`, `toggle_all_locks`, `toggle_field_locks`, `delete_authors`, `unmatch_authors`, `auto_match_authors`, `regenerate_covers`, `review_metadata_fetch`), and every change across whole libraries (`consolidate_metadata`, `delete_metadata_values`, `bulk_export_sidecar`, `bulk_import_sidecar`, `recalculate_match_scores`, `regenerate_covers` for a library), first answers with what it would change, such as the books or how many books have a value, and a token. Nothing changes until the assistant makes the same call again with that token. The token is signed by the server, fits only those exact arguments, lasts 10 minutes and ends when the server restarts. A client that asks before each tool call asks again at the second call, when the preview is already in front of the user.
- **Moving files.** When Grimmory's setting "Auto-Move Files on Metadata Update" is on, Grimmory moves and renames a book's files to the library's naming pattern after a metadata change, for example into the folder of a new author. `update_book_metadata`, `bulk_edit_metadata`, `review_metadata_fetch` and `import_sidecar` list every file that moved, old path to new, and `consolidate_metadata` does so for the books the account can see. `delete_metadata_values` and `bulk_import_sidecar` change books across a library and say that files moved, without a list. Grimmory replaces a file that already sits at the new path: two books that lead to the same path, such as two copies of one title by one author in one format, end up as one file. So before such a change these seven tools work out where every file would go, and refuse a change that would move a file onto the file of another book in the same library folder, or give two books of the change one path. When a new path differs from another file only in case or accent encoding, which many file systems and shares treat as one name, or when the paths cannot be checked, they answer with a preview and a token first. `consolidate_metadata` and `delete_metadata_values` check the books the account can see, and `bulk_import_sidecar` reads every sidecar file of the library to check. The tools report books that now share a file, among those they read. Before a change, `preview_file_moves` shows where the files of up to 50 books would go, and names books of that call that would end up at one path. `find_path_collisions` goes through a library and lists the books whose files already point at one path, and those whose files would meet at their next metadata change, with the values of the naming pattern they share. `move_files` moves the files of up to 50 books to their library's naming pattern at once, as Grimmory's Organize Files does, whether auto-move is on or off, or into another library or library folder under that library's pattern. Given a library instead, it moves every book of it whose files are not where the pattern puts them, up to 500 a call, and leaves out books whose new paths it cannot tell, such as books kept as a folder, naming them. It checks the new paths in the target folder in the same way, and always answers first with where the files would go and a token. Afterwards it lists the files that moved and the books Grimmory did not move: Grimmory reports success even for a book it skipped, for example because a file was missing. Grimmory moves files only when its storage is set as local (`DISK_TYPE=LOCAL`, the default). `update_author` changes only Grimmory's records: the files keep the old name until a book's metadata is written again.
- **Converting comics.** When Grimmory's setting "Write Metadata to CBX" is on, Grimmory writes metadata into a .cbr or .cb7 comic by rebuilding it as a .cbz file of the same name, replacing any file already there, and deleting the original. `consolidate_metadata` and `delete_metadata_values` then stop partway and leave the book pointing at the deleted file. A .cbz comic is rewritten in place. While the setting is on, `update_book_metadata`, `bulk_edit_metadata`, `review_metadata_fetch`, `import_sidecar`, `consolidate_metadata` and `delete_metadata_values` refuse when a book they change is a .cbr or .cb7 comic, and `bulk_import_sidecar` refuses libraries that hold one. A merge or deletion also changes the books with its values in libraries the account cannot see; their comics are not checked, and the preview says so to accounts that are not admins.
- **Locked fields.** Since v3.6.0, a lock in Grimmory stops only Grimmory's own changes, such as a metadata refresh, a rescan or a sidecar import; edits change locked fields on purpose. `update_book_metadata` and `bulk_edit_metadata` refuse locked fields anyway, so the assistant leaves alone what someone locked: unlock the field first if the change is wanted. `review_metadata_fetch` leaves locked fields out of a proposal, and refuses those it is told to apply. `set_cover` and the `coverUrl` of `update_book_metadata` refuse a locked cover, which Grimmory would replace with one from a URL; `regenerate_covers` leaves locked covers to Grimmory, which skips them. `consolidate_metadata` and `delete_metadata_values` act on every book and change locked fields too.
- **Book files.** Depending on Grimmory's settings, a metadata change is also written into the book file and a sidecar file. `consolidate_metadata` and `delete_metadata_values` write the book files but not the sidecar files: export the sidecar files again afterwards, or a later sidecar import brings the old values back. A cover from a URL or a generated one is also written into the book's EPUB, PDF or audio file, replacing the cover inside it, when Grimmory writes into that format; never into comics. `set_cover`, `update_book_metadata` and `review_metadata_fetch` name the file, and `regenerate_covers` the formats.
- **Fetching metadata.** `start_metadata_fetch` always asks for review, even when the library's fetch settings would apply the results at once, so a fetch job changes no book until `review_metadata_fetch` applies its proposals. The fetch job tools take only jobs the account started.
- **Checked results.** Grimmory answers some writes with success even when it did nothing, and only logs why. `export_sidecar` and `bulk_export_sidecar` refuse while sidecar files are turned off ("Enable Sidecar JSON" in the Metadata Persistence settings, off on a new install), and `export_sidecar` reads the sidecar status afterwards. `set_author_photo_url` compares the author's photo before and after. Tools that change books or authors by ID read them first, and refuse IDs that do not exist or that the account cannot see before anything changes; of several IDs, Grimmory would skip unknown ones without an error.
- **Deleting.** `delete_authors`, `delete_note`, `delete_review`, `delete_all_book_reviews` and `delete_metadata_values` cannot be undone.
- **Timeouts.** A change that times out or is cancelled may still have been made in Grimmory. The tool says so; read the item again before trying again.

## Tools

### Books

| Tool | Description |
|---|---|
| `grimmory_list_books` | List books, with paging, sorting, a library filter, a text search and facets such as authors, genres, series or read status; optionally each series as one item |
| `grimmory_list_facets` | The facets of the book list, or one facet's values with their numbers of books, for the same selection |
| `grimmory_get_series` | The books of a series in the order of their numbers, with its total and the numbers missing or shared |
| `grimmory_get_book` | One book in full, with its description |
| `grimmory_get_books` | Up to 100 books by ID in one request, naming the IDs not found |

### Libraries

| Tool | Description |
|---|---|
| `grimmory_list_libraries` | The libraries this account can see, and whether their folders can be reached |
| `grimmory_get_library` | One library, its folders and its books per format |
| `grimmory_find_duplicates` | Possible duplicates in a library, by ISBN, provider ID, title and author, folder or file name |

### Shelves

| Tool | Description |
|---|---|
| `grimmory_list_shelves` | Your shelves and public shelves, and apart from them the magic shelves, yours and public, with their rules |
| `grimmory_get_shelf_books` | The books on a shelf or a magic shelf, with paging and sorting |

### Authors

| Tool | Description |
|---|---|
| `grimmory_list_authors` | List authors, with paging, sorting and a search |
| `grimmory_get_author` | One author in full |
| `grimmory_find_author_by_name` | Find an author by exact name |
| `grimmory_get_book_authors` | The authors of a book |
| `grimmory_update_author` | Change an author's name, description or ASIN |
| `grimmory_search_author_metadata` | Search Audible for an author's data |
| `grimmory_match_author` | Link an author to an Audible entry by ASIN |
| `grimmory_quick_match_author` | Link an author to the best Audible match |
| `grimmory_unmatch_authors` | Remove the matched Audible data from authors |
| `grimmory_auto_match_authors` | Match up to 25 authors at once |
| `grimmory_search_author_photos` | Search for author photos |
| `grimmory_set_author_photo_url` | Set an author's photo from a URL |
| `grimmory_delete_authors` | Delete authors |

### Reading

| Tool | Description |
|---|---|
| `grimmory_update_read_status` | Set a book's read status (UNREAD, READING, READ, ABANDONED and others) |
| `grimmory_update_rating` | Set your personal rating, 1 to 10 |
| `grimmory_update_progress` | Set reading progress in percent |

### Notes

| Tool | Description |
|---|---|
| `grimmory_list_notes` | The notes on a book |
| `grimmory_create_note` | Add a note to a book |
| `grimmory_delete_note` | Delete a note |

### Reviews

| Tool | Description |
|---|---|
| `grimmory_list_reviews` | The stored reviews of a book |
| `grimmory_refresh_reviews` | Download a book's reviews again from the providers |
| `grimmory_delete_review` | Delete one review |
| `grimmory_delete_all_book_reviews` | Delete all reviews of a book |

### Metadata

| Tool | Description |
|---|---|
| `grimmory_list_metadata_providers` | The metadata providers and whether each is on |
| `grimmory_lookup_isbn` | Look up metadata by ISBN |
| `grimmory_batch_isbn_lookup` | Look up up to 10 ISBNs |
| `grimmory_prospective_metadata` | Ask the metadata providers about a book without changing it |
| `grimmory_update_book_metadata` | Change or clear a book's metadata fields, or apply a provider's result with its cover; optionally only the empty fields |
| `grimmory_bulk_edit_metadata` | Set or clear fields on up to 50 books |
| `grimmory_get_file_metadata` | The metadata inside the book file |
| `grimmory_get_comic_info` | The ComicInfo of a comic book archive |
| `grimmory_get_lock_fields` | The names of the metadata locks |
| `grimmory_toggle_all_locks` | Lock or unlock all fields of books |
| `grimmory_toggle_field_locks` | Lock or unlock chosen fields of books |
| `grimmory_consolidate_metadata` | Merge values such as tags or genres across the library, or split one into several |
| `grimmory_delete_metadata_values` | Delete values such as a tag from every book |
| `grimmory_recalculate_match_scores` | Recalculate every book's metadata match score |

### Covers

| Tool | Description |
|---|---|
| `grimmory_set_cover` | Set a book's cover from a URL, from its file, or generated from its title and authors |
| `grimmory_regenerate_covers` | Replace the covers of up to 500 books, or of a library, from their files or generated |

### Metadata fetch jobs

| Tool | Description |
|---|---|
| `grimmory_start_metadata_fetch` | Ask the metadata providers about up to 500 books of a library, or a whole library, in the background, keeping the results for review |
| `grimmory_get_metadata_fetch` | A fetch job's progress and the fields its proposals would change, or the account's jobs with proposals left |
| `grimmory_review_metadata_fetch` | Apply proposals of a fetch job, all fields or chosen ones, or reject them |
| `grimmory_cancel_metadata_fetch` | Stop a running fetch job |

### Files

| Tool | Description |
|---|---|
| `grimmory_preview_file_moves` | Where Grimmory would move and rename books' files after a metadata change |
| `grimmory_find_path_collisions` | Books of a library whose files point at one path, or would at their next metadata change |
| `grimmory_move_files` | Move the files of books, or of a whole library, to their library's naming pattern now, or chosen books into another library or library folder |

### Sidecar files

| Tool | Description |
|---|---|
| `grimmory_get_sidecar` | A book's sidecar file |
| `grimmory_get_sidecar_status` | Whether the sidecar file matches Grimmory |
| `grimmory_export_sidecar` | Write a book's sidecar file |
| `grimmory_import_sidecar` | Read a book's sidecar file into Grimmory |
| `grimmory_bulk_export_sidecar` | Write the sidecar files of a library |
| `grimmory_bulk_import_sidecar` | Read the sidecar files of a library into Grimmory |

### Statistics and discovery

| Tool | Description |
|---|---|
| `grimmory_get_stats` | Your reading statistics: books by status, by rating, and where you stopped; on request also your ratings by book length and decade and against outside ratings, and your reading profile |
| `grimmory_get_reading_activity` | How much you read in a week, month or year or of all time, and when: reading time by weekday and hour, books added and finished, pages, days with reading and streaks, genres, days to finish a book, or a week's single sessions |
| `grimmory_list_series` | Your progress in each series: its state, books, how many you have read, your average rating and the title to read next; with the totals of completed, in-progress and not-started series |
| `grimmory_get_library_stats` | What the library holds: books by format, language, metadata score, page count and publication decade, and the top authors, genres, series, publishers, tags or moods |
| `grimmory_get_similar_books` | Books similar to a given book |
| `grimmory_get_recommendations` | Old name of `grimmory_get_similar_books`; will be removed |
| `grimmory_get_notebook` | Your highlights, notes and bookmarks from Grimmory's reader |

### Sign-in

| Tool | Description |
|---|---|
| `grimmory_get_sign_in_status` | How the server signs in to Grimmory, whether that works, and why not; never shows a password or token |

## Skills

Besides its tools, the server offers five [skills](https://agentskills.io): instructions on which tools to use for a task and what to watch out for. The assistant loads one when your request fits it.

| Skill | What it is for |
|---|---|
| `grimmory-library` | Libraries, shelves, series, and finding books |
| `grimmory-reading` | Reading status, progress, ratings and book notes |
| `grimmory-insights` | Statistics, what to read next, reviews, and highlights from Grimmory's reader |
| `grimmory-metadata` | Editing and fetching metadata, covers, locks, sidecar files and moving book files |
| `grimmory-authors` | Author details, matching with Audible, and author photos |

There is nothing to install. Clients that support MCP's [Skills extension](https://modelcontextprotocol.io/extensions/skills/overview) get the skills from the server, in the version that fits its tools:

- **Claude Code** from version 2.1.331 on, in the terminal, the IDE extensions and the desktop app, but not with `claude -p` or the Agent SDK ([where they are supported](https://code.claude.com/docs/en/mcp#where-mcp-skills-are-supported)). With the server added as `grimmory`, a skill's command is `/grimmory:grimmory-library`. To keep Claude Code from loading them, add the rule `Skill(mcp__grimmory__*)` to `deny` in its permissions.
- **Chats in Claude**, on the web and in the desktop and mobile apps, when the server is added as a connector ([where they load](https://claude.com/docs/connectors/building/skills)).

On Team and Enterprise plans, the organization may have to turn on skills from MCP servers first. All other clients use the tools without the skills. For a client that reads skills from disk, copy the folders in `skills/` to where it looks for them, and copy them again after an update.

The server offers all five skills even when some tools are turned off or the account lacks their permissions. Each skill tells the assistant what a missing tool means.

## Examples

```
"Which books am I reading at the moment?"
"Show the books on my 'To read' shelf"
"Find books like Pride and Prejudice"
"Rate Emma 8 out of 10"
"Add a note to book 123 about the ending"
"How many books did I finish, by rating?"
"How much did I read this year, and at what time of day?"
"Which series have I started, and what comes next in each?"
```

## Troubleshooting

### Signing in

- **Every tool answers with an error about the sign-in or the settings.** Ask for `grimmory_get_sign_in_status`: it shows how the server signs in, the last sign-in and why it failed. After fixing a setting, restart the server.
- **"Sign-in failed (401)".** Check `GRIMMORY_USERNAME`: it must be the username, not the e-mail address. After 5 failed sign-ins, Grimmory blocks the username and your address for 15 minutes.
- **"no session … is stored".** The server has no password and finds no session for `GRIMMORY_URL`. Run `login` with the same `GRIMMORY_URL` and, if you changed it, the same `GRIMMORY_MCP_SESSION_FILE`; in Docker, with the same volume. See [Signing in once](#signing-in-once).
- **"The session stored for … has ended".** It went 30 days without use, or the account signed out everywhere. Run `login` again.
- **"Sign-in by the proxy failed".** The server has no password and no stored session, so it asked the proxy in front of Grimmory to sign it in. Run `login`, or see [A proxy in front of Grimmory](#a-proxy-in-front-of-grimmory).
- **Single sign-on.** If your Grimmory allows only OIDC sign-in, a password works only for admin accounts. Other accounts sign in with `login --sso` or `login --refresh-token`; see [Single sign-on](#single-sign-on).
- **`login --sso`: the provider shows an error about the redirect address.** Its admin has to allow `http://127.0.0.1:53640/oauth2-callback` for Grimmory's client; see [Single sign-on](#single-sign-on). Until then, `login --refresh-token` works.
- **`login --sso`: "Grimmory refused the sign-in from http://127.0.0.1:53640".** Grimmory's `ALLOWED_ORIGINS` leaves out that address: add it, or use `login --refresh-token`.

### Using the tools

- **A tool is missing.** The account may lack its permission (see [Permissions](#permissions)), or `GRIMMORY_MCP_READ_ONLY` or `GRIMMORY_MCP_DISABLE_TOOLS` turned it off (see [Turning tools off](#turning-tools-off)).
- **The skills are missing.** Check that your client supports them (see [Skills](#skills)). Claude Code shows them only when `/mcp` lists a **Protocol** for the server, which takes a start within 3 seconds; the server signs in to Grimmory first, so a slow Grimmory can delay it. Select **Reconnect** there to try again. If the server cannot read a skill, its log says so.
- **403 or "Access denied".** The library is not assigned to the account, or an admin took away a permission since the server last read them; see [Permissions](#permissions).
- **"answered with its web page".** `GRIMMORY_URL` points somewhere other than Grimmory, or your Grimmory version lacks this route. The server is tested with the Grimmory versions named at the top.

### Over HTTP and OAuth

- **Over HTTP, 401.** The client sends no `Authorization: Bearer <token>` header, or another token than `GRIMMORY_MCP_HTTP_TOKEN`. The server's log names the reason.
- **Over HTTP, 403 "Origin not allowed".** A browser-based client sends an origin that `GRIMMORY_MCP_HTTP_ORIGINS` does not list; see [Over HTTP](#over-http).
- **OAuth: the client says it cannot find how to sign in.** The reverse proxy does not pass the two `/.well-known/` addresses on to the server, or `GRIMMORY_MCP_PUBLIC_URL` is not the address the client uses; see [Signing in with OAuth](#signing-in-with-oauth).
- **OAuth: the provider refuses the redirect address.** The provider's admin has not added `https://grimmory.example.com/mcp/oauth2-callback`, with your server's address, to Grimmory's client; see [Signing in with OAuth](#signing-in-with-oauth).
- **OAuth: the sign-in page says that `ALLOWED_ORIGINS` has to list the server's address.** Grimmory refused the provider's answer from the server's address. Add it to Grimmory's `ALLOWED_ORIGINS`, or leave that setting at `*`.
- **OAuth: a client that worked has to sign in again.** Its grant lapsed after 30 days without use, someone ended it with `grants revoke`, the account signed out everywhere in Grimmory, or the client sent a refresh token a second time, which ends a grant. The server logs the last two with the grant's ID.

### Other

- **No answers to requests piped in by hand.** The server stops as soon as its input closes, as MCP clients expect, and drops the requests it has not answered yet. With `echo ... | npx -y grimmory-mcp`, the input closes at once. Keep it open until the answers arrive, or try the server with an MCP client such as the MCP Inspector.

## Development

```bash
npm ci                    # install the locked dependencies
npm run build             # build dist/
npm run dev               # compile on change
npm test                  # run the tests
npm run test:coverage     # run the tests and report coverage
npm run test:integration  # run the integration tests against a real Grimmory in Docker
npm run typecheck         # type-check the source and the tests
npm run lint              # lint with ESLint and typescript-eslint
npm run smoke             # start the built server against a fake Grimmory
npm run evals             # measure with Claude Code what the skills add to the tools
npm run check:docs        # compare the README, the skills and the evaluations with the registered tools
npm run check:package     # check which files the npm package would hold
npm run check             # lint, typecheck, test:coverage, build, smoke, check:docs and check:package
```

The tests replace `fetch` with a fake Grimmory, so they need no server. The fake answers as a real Grimmory answered in the integration tests (the recordings in `tests/fixtures/grimmory/`), and the tests check the method, path, query and body of every request. The smoke test starts `dist/index.js` against a small fake Grimmory on 127.0.0.1 and checks the protocol, both the 2026-07-28 opening and the 2025 one, the tool list, also for an account without permissions, the skills, sign-in failure and shutdown, over stdio and with `http`, and OAuth's sign-in page with single sign-on. `SMOKE_IMAGE=grimmory-mcp npm run smoke` runs it against a Docker image instead; with Docker Desktop, also set `SMOKE_DOCKER_HOST=host.docker.internal`.

The integration tests need Docker. `npm run test:integration` builds the server and starts, with `integration/compose.yaml`, the newest of the tested Grimmory versions, MariaDB, and Dex as Grimmory's OIDC provider. It seeds them with two libraries, five accounts with different permissions and one that signs in through Dex, shelves, reading state, notes and reviews, and calls the tools through the built server as a client would: first the tools that only read, then those that write. A proxy between the server and Grimmory records the requests and the answers, and the recordings that the fake answers from must still match them: a difference fails the run, and `npm run test:integration -- -u` writes the new answers into the recordings. Against a Grimmory newer than the tested versions, fields that it added to an answer are only named. Grimmory stays off the internet: the seed switches off everything in it that reaches out, and its container gets a DNS server that answers nothing, for the author searches that no setting covers. The libraries hold a fixed test set of public-domain books, committed under `integration/library/`: EPUBs from [Standard Ebooks](https://standardebooks.org), and comics, a PDF and audiobooks made by `integration/build-library.mjs`. `integration/library/library.json` lists them, with the metadata Grimmory stores for each, which the tests compare against. The tests use a copy of the set, and everything is removed afterwards; `npm run test:integration -- --keep` leaves the instance running, as the tests left it, and `node integration/run.mjs --down` removes it. `GRIMMORY_IT_IMAGE` runs them against another Grimmory image, named with its tag, and `GRIMMORY_IT_TRANSPORT=http` talks to the server over HTTP instead of stdio. CI runs them over both, and also against the older tested version, without comparing the recordings, which hold the newest version's answers.

The evaluations ask Claude questions about the same test library, with and without the skills; [CONTRIBUTING.md](CONTRIBUTING.md#evaluating-the-skills) says how to run them and how to add one.

GitHub Actions runs `npm ci` and the checks of `npm run check` on Linux and Windows with Node.js 24 and 26, runs the integration tests on Linux and smoke-tests the Docker image. Every day it also runs the integration tests against Grimmory's newest release and nightly image, if they are new, and keeps an issue open while they fail.

```
src/
├── index.ts                   # command-line entry: configuration, sign-in, stdio or HTTP, shutdown
├── cli.ts                     # the commands: login, logout, status, token, grants, help
├── http.ts                    # MCP over Streamable HTTP: the token, the checks, the shutdown
├── lib.ts                     # library entry: what other programs import
├── server.ts                  # builds the MCP server and registers the tools
├── skills.ts                  # reads the skills that the server serves
├── permissions.ts             # Grimmory's permissions, and the tools each one unlocks
├── confirmation.ts            # the signed tokens that confirm a large change
├── naming-pattern.ts          # where Grimmory puts a book's files
├── constants.ts, enums.ts     # limits and Grimmory's enum values
├── utils.ts                   # logging to stderr, HTML stripping, output limits
├── types.ts                   # Grimmory's request and response shapes
├── schemas/                   # tool inputs (index.ts) and outputs (output.ts), in Zod
├── oauth/                     # OAuth for clients of `http`: the endpoints, the sign-in page, clients and grants
├── services/
│   ├── grimmory-client.ts     # HTTP client: sign-in, refresh, timeouts, event streams
│   ├── session-store.ts       # the sessions that login stores
│   ├── sso.ts                 # single sign-on through Grimmory's identity provider
│   ├── grant-store.ts         # the grants file of OAuth clients
│   ├── locked-file.ts         # files that several processes change
│   └── response-formatter.ts  # structured content, and its text as JSON or Markdown
└── tools/                     # one file per tool group; common.ts holds what they share
skills/                        # the skills: one folder each, with its SKILL.md
tests/                         # Vitest tests against a fake Grimmory
tests/integration/             # Vitest tests against a real Grimmory
integration/                   # the integration stack: compose file, test set, seed and runner
evals/                         # questions for Claude that measure the skills, and their runner
scripts/                       # smoke test, documentation check and package check
```

## Contributing

Contributions are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) describes how: one feature or fix per pull request against `main`, commit messages that follow Conventional Commits, and releases made by release-please from them.

## License

GPL-3.0-only. See [LICENSE](LICENSE).

## Acknowledgments

- Started by [bannert1337](https://github.com/bannert1337/grimmory-mcp), who wrote the original server; this project builds on their work
- Built for [Grimmory](https://github.com/grimmory-tools/grimmory), a self-hosted book library
- Uses the [Model Context Protocol](https://modelcontextprotocol.io)
