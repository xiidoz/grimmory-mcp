// Commit messages follow Conventional Commits: release-please works out the next version and the changelog
// from them (see "Commit messages" in CONTRIBUTING.md). Checked by the commit-msg hook in .husky/ and by
// .github/workflows/commits.yml. A scope is welcome where it helps, but not required.
export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    // Bodies and footers quote URLs and log lines, and Dependabot pastes release notes.
    'body-max-line-length': [0],
    'footer-max-line-length': [0],
  },
};
