# NAVIGATORS Repository Agent Rules

Apply this mandatory GitHub Pull Request workflow to every feature, bug fix, optimization, security improvement, UI update, and development task in this repository (`https://github.com/dr5t/NAVIGATORS.git`, remote `navigators-origin`, base branch `main`). Explicit user task-specific restrictions take precedence over defaults.

## 1. Before Implementation

- Verify repository, remote URL, current branch, and working tree status (`git status`).
- Preserve any existing uncommitted work.
- Fetch the latest `main` branch (`git fetch navigators-origin main`).
- Never implement changes directly on `main`; always create a dedicated branch using `feat/<name>`, `fix/<name>`, `perf/<name>`, `security/<name>`, `refactor/<name>`, `test/<name>`, or `chore/<name>`.

## 2. Pull Request Lifecycle

- Push the first meaningful commit and open a Draft Pull Request against `navigators-origin/main` as early as possible (without making empty/meaningless commits), stating task objective, implementation scope, acceptance criteria, and expected testing requirements.
- Work exclusively on the dedicated branch using minimum file inspection, smallest correct implementation, existing architecture/security/design preservation, zero mock production data, and minimal comments/dependencies/docs.
- Use conventional commit messages and keep secrets, APKs, build artifacts, `node_modules`, databases, and temporary files untracked and uncommitted.

## 3. Testing, Review & Completion

- Before merging, run all relevant regression tests and required builds, inspect the full diff, verify security/performance/compatibility, resolve conflicts safely, and verify GitHub status checks and approvals.
- Never fabricate test results, bypass branch protections, force merge, or push directly to `main`.
- If mandatory tests fail, required physical-device validation is unavailable, or critical defects remain, keep the PR open and report the blocker.
- Update the PR description with implementation summary, actual files changed, actual test/build results, performance/storage impact, and remaining limitations, then mark ready for review.

## 4. Merge & Cleanup

- Only after all mandatory checks, acceptance criteria, and required approvals pass, squash merge the PR into `main`, delete the completed feature branch, sync local `main`, confirm remote `main` commit, and verify a clean working tree. Do not deploy manually unless explicitly authorized.
