# Contributing

Thank you for considering a contribution. This document says how the project is set up and what a change is expected to look like.

## Ground rules

- **No real library in tests.** Write tools rename and move files and change metadata. Tests use a fake Grimmory; live checks use a throwaway Grimmory with public-domain books, never anyone's real library.
- **stdout carries the protocol.** Everything the server logs goes to stderr; ESLint forbids `console` in `src/`.
- **Every write tool is annotated** (`readOnlyHint: false`, and `destructiveHint: true` when it replaces or deletes data), so that MCP clients can ask before each call.
- **Node.js 24 or newer.** `.node-version` names the version the Docker image and the release use.
- **Language.** Code, comments, tool descriptions, error messages and documentation are in English.

## Getting started

```sh
git clone https://github.com/xiidoz/grimmory-mcp.git
cd grimmory-mcp
npm ci            # installs the tools and the commit message hook, and builds dist/
npm run check     # lint, typecheck, tests with coverage, build, smoke test, docs check and package check
```

The commands, the tests and the layout of `src/` are described under [Development](README.md#development) in the README.

## Commit messages

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/). This is not a matter of taste: the next version number and the changelog are worked out from them (see [Releases](#releases)).

```text
<type>[(<scope>)][!]: <summary>

[body: what changes and why, where the summary does not say it all]

[footers, for example "BREAKING CHANGE: …" or "Refs: #12"]
```

For example:

```text
fix: refuse a shelf ID that is not a number
```

```text
feat(docker): run as a user that the image names by number
```

The type says what kind of change it is, and with that what it does to the version:

| Type | Use it for | Release |
| --- | --- | --- |
| `feat` | something new for users of the server: a tool, an argument, a setting | minor version |
| `fix` | a bug fix, and updates of what ships with the server (dependencies, the base image) | patch version |
| `perf` | faster or leaner, same behaviour | patch version |
| `revert` | taking back an earlier commit | patch version |
| `docs` | documentation only | none |
| `test` | tests and evaluations only | none |
| `refactor` | restructuring without a change in behaviour | none |
| `style` | formatting, no change in meaning | none |
| `build` | packaging, development dependencies, the Dockerfile's build stages | none |
| `ci` | workflows in `.github/` | none |
| `chore` | anything else that changes neither the code nor its tests | none |

- **Summary:** imperative ("add", not "added"), lower case, no full stop, the whole first line at most 100 characters. Write it for someone reading the changelog: say what changes for them, not which file was touched. The title of a pull request gets ` (#123)` behind it on `main`, so it has 93 characters at most.
- **Scope:** optional. Add one where it helps the reader, such as `docker`, `deps` or a tool group (`books`, `authors`, `metadata`).
- **Breaking changes** get a `!` before the colon and a `BREAKING CHANGE:` footer that says what to do. They lead to a new major version (1.4.2 to 2.0.0). A change is breaking when users have to act: a tool is removed or renamed, or is off by default; an argument or an environment variable is removed, renamed or changes its meaning; the minimum Node.js version is raised. New tools, arguments and settings are not breaking.

The convention is checked twice. `npm ci` installs a git hook that rejects a malformed message right away, and CI checks every commit of a pull request and its title, as it will stand on `main` (`.github/workflows/commits.yml`). To correct a message, use `git commit --amend` for the last commit and an interactive rebase for earlier ones.

## Pull requests

- **Plans live in issues, not in files.** A planned change, its specification and its open questions go in an [issue](https://github.com/xiidoz/grimmory-mcp/issues), where the decisions are recorded too; the pull request that builds it links the issue. The [project board](https://github.com/users/xiidoz/projects/1) shows these issues by status. Files in the repository describe what exists.
- **One feature or fix per pull request,** on a branch named after it: `feat/series-tools`, `fix/shelf-id-check`, `docs/permissions`. Pull requests are squashed: the whole branch becomes one commit on `main`.
- **The title becomes that commit's message and the line in the changelog.** It follows [the commit message convention](#commit-messages), and so do the commits of the branch.
- **The description begins with the change:** what was wrong or missing, as a user met it, then what is different now. Say how it was tested, and whether against the fake Grimmory only or against a throwaway instance as well.
- `npm run check` passes. CI runs it on Linux and Windows, with Node.js 24 and 26, runs the integration tests and smoke-tests the Docker image.
- A new or changed tool comes with tests against the fake Grimmory, and with the README's tool tables and the skills updated: `npm run check:docs` compares them with the tools the server registers.
- Everything in `skills/` reaches the users: the server serves it, and the npm package and the Docker image contain it. So the folder holds only skills, each with a `name` and a `description` in its header. Put the description in quotes when it contains a colon followed by a space.
- A skill says what no single tool can: which tool fits a task, how several work together, and what to tell or ask the user. What one tool does belongs in its description, which Claude reads anyway. Every tool that needs a permission is named in a skill, so that Claude can tell the user when it is missing; `npm run check:docs` checks that.
- `CHANGELOG.md` and the version in `package.json` and `server.json` are not edited by hand: release-please writes them.

Open the pull request against `main`.

`main` only takes pull requests, and only those that contain its latest commit and have passed the checks "CI passed" and "Conventional Commits". A pull request that was opened before another one was merged has to be brought up to date first, with "Update branch" or by rebasing it; its checks then run again.

## Evaluating the skills

`npm run evals` measures what the skills add to the tools. It asks Claude the questions in `evals/` about the integration tests' library, once with the skills and once with the server's tools alone, and prints both scores next to each other. Run it before and after you change a skill, and put the two results in the pull request.

```sh
npm run evals                                          # every case three times per side, with Sonnet
npm run evals -- --model haiku                         # with another model
npm run evals -- --case two-spellings --runs 1 --keep  # one case, once; Grimmory stays for the next call
npm run evals -- --case two-spellings --reuse          # again, with that Grimmory
npm run evals -- --max-cost-usd 5                      # start no more runs once they have cost this much
```

It needs Docker and a signed-in [Claude Code](https://code.claude.com/docs), whose `claude plugin eval` runs the cases. Every run is a conversation that counts against your plan or API key, so CI does not run them. All cases together take about three minutes, and cost about $8.50 with Sonnet and $0.50 with Haiku at list prices.

**Reading the result.** A score is the share of a case's checks that passed, averaged over its runs. With three runs, one that goes wrong moves a score by up to 0.33, so a small difference in a single case says little: repeat the case with more `--runs`, and read what Claude did. The conversations and the reports are in the folder that the last lines name. "Skills used" shows in how many runs Claude opened which skill; it does not count.

**Writing a case.** A case is a folder `evals/<skill>/<case>/` in the [format of `claude plugin eval`](https://code.claude.com/docs/en/plugin-evals): `prompt.md` holds the question, and each file in `graders/` one check.

- Ask as a user would, without naming a tool. Good cases have a catch that the skill is there for, such as a rating out of five where Grimmory stores one out of ten.
- Check what comes out, not the way there: what the answer says, or that the right change was made. Prefer fixed checks (`regex`, `tool_used`) to a model's judgement (`llm`). An answer that asks before it changes something can be as right as one that makes the change.
- Watch each check fail and pass before you rely on it: a pattern that is too loose accepts a wrong answer.
- Every run signs in with an account of its own, so a case may change read status, progress, ratings and notes. Metadata is shared by all accounts: add a case that changes it to `METADATA` in `evals/account.mjs`, which puts it back before each run.

## Releases

Releases are made by [release-please](https://github.com/googleapis/release-please) (`.github/workflows/release.yml`); nobody sets a version or writes the changelog by hand.

1. After every push to `main`, release-please updates a pull request named `chore(main): release X.Y.Z`. It contains the next version in `package.json`, `server.json` and `src/server.ts` and the new section of `CHANGELOG.md`, all worked out from the commit messages since the last release. As long as there are only commits that lead to no release (see the table above), there is no such pull request.
2. Merging that pull request is the release. The commit is tagged `vX.Y.Z`, a GitHub release with the same notes is published, and the Docker image is pushed as `latest`, `X.Y.Z`, `X.Y` and `X`. Every commit on `main` is pushed as `edge`, released or not.

The first release is 1.0.0 (`initial-version` in `release-please-config.json`). After it, breaking changes raise the major version, features the minor version and fixes the patch version. To release another version than the one release-please works out, add a footer such as `Release-As: 1.5.0` to a commit message; the release pull request then proposes that version.

The rule for `main` holds for the release pull request too: it cannot be merged while `main` has a commit that it does not contain. The workflow moves it on top of `main` after every push. Should it be behind all the same, start the workflow "Release" by hand for `main` (Actions, Release, Run workflow) and wait for it; if the pull request is still behind after that, use "Update branch".

GitHub starts no workflows for what a workflow does with its own token, so the checks of the release pull request do not run by themselves. Close the pull request and reopen it to start them, each time the workflow has written or moved it; or store a token with write access to contents, pull requests and issues as the secret `RELEASE_PLEASE_TOKEN`, with which they start by themselves.

### Publishing to npm

The workflow has a job that publishes each release to npm, with provenance and without a stored token ([trusted publishing](https://docs.npmjs.com/trusted-publishers)). It stays off until the repository variable `NPM_PUBLISH` is `true`.

The package is `grimmory-mcp`, unscoped. `repository`, `bugs` and `homepage` in `package.json` point at this repository: npm rejects a trusted publish whose repository differs from the one that runs the workflow. Should the package move to another repository, these fields and the trusted publisher on npmjs.com move with it. Before switching the job on:

1. Publish the first version by hand, with `npm publish` in a clean checkout of `main`: npm adds a trusted publisher only to a package that exists.
2. On npmjs.com, add the trusted publisher: this repository, the workflow `release.yml`, the environment `release`, with `npm publish` among the allowed actions. Do this shortly before a release: npm drops a trusted publisher that has published nothing within 2 days. Create the environment `release` under Settings, Environments.
3. Set the variable `NPM_PUBLISH` to `true` under Settings, Secrets and variables, Actions, Variables.

### Publishing to the MCP Registry

`server.json` is the server's entry in the [MCP Registry](https://registry.modelcontextprotocol.io), under the name `io.github.xiidoz/grimmory-mcp`. Once a release is on npm and on ghcr.io, the workflow enters it there. It signs in with GitHub's token for the run, which allows it names under `io.github.xiidoz/`, so there is no account and no secret to set up.

- The registry looks for the name in the package and in the image it is given: as `mcpName` in `package.json` and as a label in the `Dockerfile`. `tests/registry.test.ts` checks that these, the versions and the settings agree, and CI checks `server.json` with the registry's own tool, `mcp-publisher`.
- A version that is entered cannot be changed. A correction to `server.json` reaches the registry with the next release.
- `repository.id` is GitHub's number for this repository (`gh api repos/xiidoz/grimmory-mcp --jq .id`). It changes when the project moves to another repository.
- When the job fails, the release itself is out. Use "Re-run failed jobs" on the run once the cause is gone; a version that was entered after all stays as it is.

## The original project

This project started as a fork of [bannert1337/grimmory-mcp](https://github.com/bannert1337/grimmory-mcp) and goes its own way: no change here waits for one there. To look at changes in the original, add it as a remote:

```sh
git remote add upstream https://github.com/bannert1337/grimmory-mcp.git
git fetch upstream
```

Changes from there come in through a pull request from a branch that merges `upstream/main`. That pull request is merged with a merge commit, not squashed, so that git knows what has been taken over.

Until 1.0.1, this project was developed in a fork on GitHub, which is now [xiidoz/grimmory-mcp-archive](https://github.com/xiidoz/grimmory-mcp-archive). The issues and pull requests from that time are there, and a number such as `(#104)` in a commit message up to 1.0.1 means one of them.

## For maintainers

Outside the repository files:

- The rule for `main` is a ruleset under Settings, Rules: a pull request is required, and so are the status checks "CI passed" and "Conventional Commits" together with "Require branches to be up to date before merging". Nobody is exempt from it.
- Under Settings, Actions, General, "Allow GitHub Actions to create and approve pull requests" has to be switched on, or release-please cannot open its pull request.
- The image's package `grimmory-mcp` on ghcr.io took the visibility of the repository when it was first pushed: it is public, and anyone can pull it without signing in.
- Dependabot alerts and security updates are switched on under Settings, Advanced Security. Version updates need no switch there: `.github/dependabot.yml` turns them on and sets their commit messages.

## Reporting bugs

Open an issue with what you did, what you saw and what you expected, the version of the server and of Grimmory, and your MCP client. Leave out your Grimmory's address and anything from your library you would not publish. A problem in Grimmory itself belongs in [Grimmory's issues](https://github.com/grimmory-tools/grimmory/issues).

## Licence of contributions

The project is licensed under the [GNU General Public License v3.0 only](LICENSE). Contributions are accepted under the same licence.
