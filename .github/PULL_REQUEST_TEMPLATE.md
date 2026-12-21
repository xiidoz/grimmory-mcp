<!--
What does this change, and why? Begin with what was wrong or missing, as a user met it, then say what is
different now and how it was tested. Link the issue if there is one.

The title becomes the commit message on main when the pull request is squashed, and the line in the changelog.
It and every commit follow Conventional Commits, for example "fix: refuse a shelf ID that is not a number" or
"feat: add a tool to list series". See "Commit messages" in CONTRIBUTING.md.

This repository is a fork: the base of this pull request is main of xiidoz/grimmory-mcp, not the original
repository.
-->

## Checklist

- [ ] `npm run check` passes
- [ ] Title and commit messages follow Conventional Commits; a breaking change is marked with `!` and a `BREAKING CHANGE:` footer
- [ ] A new or changed tool has tests against the fake Grimmory, and the README's tool tables and the skills are updated
- [ ] Every write tool is annotated: `readOnlyHint: false`, and `destructiveHint: true` when it replaces or deletes data
- [ ] Nothing ran against a real library, only against the fake Grimmory or a throwaway instance
