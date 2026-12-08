# NAVIGATORS Repository Agent Rules

Apply this mandatory Multi-PR Autonomous Development Workflow to every feature, bug fix, optimization, security improvement, UI update, and development task in this repository (`https://github.com/dr5t/NAVIGATORS.git`, remote `navigators-origin`, base branch `main`). This supersedes the prior single-PR workflow. Explicit task-specific restrictions and mandatory validation requirements take precedence.

## 1. Minimum Five Pull Requests Per Task

- Divide every sufficiently scoped development task into at least five meaningful, independently reviewable stages; implement, test, push, and automatically merge each stage as its own PR:
  1. Core feature implementation.
  2. Functional integration and lifecycle management.
  3. UI/UX and user-facing functionality.
  4. Security, reliability, and performance optimization.
  5. Regression testing, bug fixes, and final stabilization.
- Adapt this breakdown to the task; use more than five PRs for larger tasks when necessary.
- Never create empty PRs, artificial changes, unnecessary files, fake improvements, or meaningless commits merely to satisfy the count.
- For genuinely small tasks that cannot be meaningfully divided into five PRs, report the exception.

## 2. Automatic Sequential Execution

- For each implementation stage:
  1. Fetch `navigators-origin main`.
  2. Create a dedicated branch (`feat/<name>`, `fix/<name>`, `perf/<name>`, `security/<name>`, `refactor/<name>`, `test/<name>`, or `chore/<name>`).
  3. Implement the assigned stage cleanly.
  4. Create meaningful conventional commits.
  5. Push the branch to `navigators-origin`.
  6. Create a Pull Request targeting `main`.
  7. Review the complete diff and run relevant automated tests and build checks.
  8. Automatically squash merge when all mandatory checks pass.
  9. Delete the merged feature branch and synchronize local `main` with `navigators-origin/main`.
  10. Proceed directly to the next stage without waiting for manual confirmation.
- Execute dependent stages sequentially; execute independent stages in parallel only when conflict-free.

## 3. Automatic Merge Authorization

- Pre-authorized operations (do not ask repeatedly): branch creation, scoped source-code changes, git commits, GitHub pushes, PR creation/updates, automatic squash merges, merged branch deletion, and `main` synchronization.
- Never push directly to `main`, bypass mandatory checks, skip required approvals, violate branch protection rules, or merge unresolved security issues. Keep blocked PRs open with accurate explanations.

## 4. GitHub Authentication and Connectivity

- Verify GitHub authentication (`gh` or authorized GitHub integration) before implementation and resolve auth or TLS trust issues only through secure supported mechanisms.
- Never disable TLS certificate verification, expose access tokens, or commit credentials.
- If GitHub API access is unavailable, preserve completed work and report the exact blocker.

## 5. Strict Development Requirements

- Minimum five meaningful PRs per sufficiently scoped task; auto-merge every eligible PR.
- Zero unnecessary comments, mock production data, unnecessary dependencies, duplicate implementations, unnecessary docs, broad repository scans, or unrelated modifications.
- Minimize code, computation, API requests, storage, and bundle size while preserving existing functionality, architecture, security, and UI.
- Keep `main` functional after every merge and never deploy manually unless explicitly authorized.

## 6. Final Reporting

- Provide a consolidated PR table (`PR number`, `PR title`, `Branch name`, `GitHub PR URL`, `Test results`, `Merge status`, `Merge commit hash`) plus `Total PRs created`, `Total PRs merged`, `Total tests passed and failed`, `Build status`, `Updated APK path and size` (where applicable), `Remaining limitations`, and `Final working tree status`.
