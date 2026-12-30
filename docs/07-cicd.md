# TempoBase — CI/CD Pipeline

> Continuous integration and deployment guidance.

## 1. Core Pipeline Goals

- Fast feedback for frontend and Route Handler changes
- Stable automated test gates
- Deployment path that matches the Vercel + Neon runtime model

## 2. CI Gates

`.github/workflows/ci.yml` runs on every pull request and on every push to `main`. It uses no repository secrets, so it also runs on pull requests from forks.

| Job | Checks |
| --- | --- |
| `app (lint)` | ESLint |
| `app (typecheck)` | `tsc --noEmit` |
| `app (test)` | Vitest suite |
| `app (build)` | `prisma migrate deploy` on an empty disposable PostgreSQL, then the Next.js production build |
| `extensions` | MCP server typecheck, tests and build; Chrome extension lint and build |
| `ci` | Fails unless every job above succeeds. This is the check to require on `main`. |

Every job installs with the frozen lockfile. Playwright E2E tests do not run in CI; run `pnpm test:e2e` locally.

Actions are pinned to a full commit SHA. Dependabot (`.github/dependabot.yml`) proposes updates weekly.

A Vercel production deployment starts on the push to `main` and does not wait for this workflow.

## 3. Suggested Commands

| Area | Command |
| --- | --- |
| Install | `pnpm --dir app install --frozen-lockfile` locally, or Vercel install with root directory `app` |
| Lint | `pnpm lint` |
| Typecheck | `pnpm --dir app exec tsc --noEmit` |
| Build | `pnpm build` |
| Unit/UI tests | `pnpm test` |
| E2E tests | `pnpm test:e2e` |
| Prisma generate | `pnpm prisma:generate` |

## 4. Deployment Expectations

The deployment path should document:

1. environment variable setup,
2. database migration execution,
3. deployment trigger,
4. smoke validation for auth and core flows,
5. rollback considerations.

## 5. Related Documents

- [06-infrastructure.md](06-infrastructure.md) — Deployment target and environment rules
- [09-testing.md](09-testing.md) — Required test strategy
- [specs/progress.status.md](../specs/progress.status.md) — Current validation posture and known risks
