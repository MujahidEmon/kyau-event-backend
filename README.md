# KYAU University Event & Seminar Management System — Backend API

Backend REST API for the Khwaja Yunus Ali University (KYAU) event, seminar, workshop, conference, training, and department-tour management platform.

**Status: implemented and tested.** 541 tests pass against a real PostgreSQL instance. See [docs/HANDOVER.md](docs/HANDOVER.md) for what is implemented, partial, and not implemented — that document is the place to start if you are taking this over.

## Source of truth

`PROJECT_CONTEXT.md` (repository root) is the **top-level product source of truth**. If this README or any file under `docs/` disagrees with `PROJECT_CONTEXT.md`, `PROJECT_CONTEXT.md` wins.

Throughout the docs, items are labeled:

| Label | Meaning |
|---|---|
| `[CONFIRMED]` | Stated as a requirement in `PROJECT_CONTEXT.md`. |
| `[PROPOSED]` | A design proposal from the team/agent. **Not approved.** Needs product-owner review. |
| `[OPEN]` | An unresolved decision. Blocks implementation on the affected area. Not to be guessed. |

## What the system is

Three clients share one backend:

1. **Student / Participant mobile app** — React Native + Expo. Discover events, register, submit manual payment proof, display a QR ticket.
2. **Admin & Organizer web dashboard** — Next.js. Create/approve/publish events, review registrations and payments, run check-in, view reports.
3. **Shared backend REST API** — Express 5 under `/api/v1`. The single source of truth for authentication, authorization, event visibility, registration state, payment state, ticket validity, attendance, certificates, and audit records.

The backend enforces all business rules. Clients are thin; no rule may exist only in a client.

## Planned technology stack `[CONFIRMED]`

| Concern | Choice |
|---|---|
| Runtime | Node.js |
| Framework | Express.js 5 |
| Language | JavaScript, ES Modules (no TypeScript) |
| Database | PostgreSQL |
| ORM | Prisma |
| Validation | Zod |
| Auth | JWT access tokens + refresh-token rotation |
| Password hashing | Argon2id or bcrypt |
| Logging | Pino (structured, redacted) |
| Security middleware | Helmet, configurable CORS, rate limiting |
| File storage | Cloudinary |
| API docs | Swagger / OpenAPI |
| Tests | Vitest + Supertest `[CONFIRMED: Vitest chosen]` |

Architecture style: **modular monolith**, one PostgreSQL database. No microservices, Kubernetes, Redis, or queues unless a concrete requirement justifies them.

## Repository layout

```text
kyau-event-backend/
├── prisma/                 # schema, migrations, seed (not yet created — Prompt 07)
├── src/
│   ├── config/             # env validation, logger (prisma client & cloudinary later)
│   ├── middlewares/        # error handling, rate limits, (authn/authz/validation later)
│   ├── modules/            # one folder per business domain (empty until Prompt 09+)
│   ├── routes/             # mounts /api/v1 (+ health)
│   ├── utils/              # AppError, response helpers
│   ├── app.js              # Express app assembly (no listen)
│   └── server.js           # HTTP listener + graceful shutdown
├── tests/                  # Vitest + Supertest
├── docs/                   # project documentation
├── eslint.config.js
├── vitest.config.js
├── .env.example            # placeholders only
├── .gitignore
├── package.json
└── README.md
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for full module boundaries.

## Getting started

**Requirements:** Node.js **≥ 20.12** (developed on Node 24), npm ≥ 10.

```bash
# 1. Install dependencies
npm install

# 2. Create your environment file (placeholders are safe defaults for local dev)
cp .env.example .env      # Windows PowerShell: Copy-Item .env.example .env

# 3. Run the API (auto-restarts on change)
npm run dev
# → http://localhost:4000/api/v1/health
```

### Available scripts

| Script | Purpose |
|---|---|
| `npm run dev` | Start with `node --watch` (development) |
| `npm start` | Start the server (production-style) |
| `npm test` | Run the Vitest suite once |
| `npm run test:watch` | Vitest in watch mode |
| `npm run lint` | ESLint over the repo |
| `npm run lint:fix` | ESLint with autofix |
| `npm run prisma:generate` | Generate Prisma client (after schema exists) |
| `npm run prisma:migrate` | Create/apply dev migrations |
| `npm run prisma:deploy` | Apply migrations in CI/production |
| `npm run prisma:studio` | Open Prisma Studio |
| `npm run prisma:seed` | Run the seed script |

### Environment variables

Copy `.env.example` → `.env`. Values are placeholders; fill in real ones as each phase lands.

| Variable | Required now | Notes |
|---|---|---|
| `NODE_ENV` | yes | `development` / `test` / `production` |
| `PORT` | no | default `4000` |
| `LOG_LEVEL` | no | pino level, default `info` |
| `CORS_ORIGINS` | no | comma-separated origins, or `*` (dev only). Credentials are disabled when `*` |
| `RATE_LIMIT_WINDOW_MS` / `RATE_LIMIT_MAX` | no | global rate limit |
| `REDIS_URL` | no | shared rate-limit store. Set it when running more than one instance so limits aggregate; leave empty for a single instance |
| `DATABASE_URL` | **required** | PostgreSQL connection string |
| `JWT_ACCESS_SECRET` / `JWT_ACCESS_TTL` | **required** in production | auth |
| `JWT_REFRESH_SECRET` / `JWT_REFRESH_TTL` | **required** in production | auth |
| `CLOUDINARY_*` | **required** in production | private media / payment proof |
| `ENABLE_API_DOCS` | no | serve Swagger UI in production (`true`) |

Environment is validated at boot by Zod (`src/config/env.js`); invalid values fail fast with a readable message and never print secrets.

### API documentation

The full contract is generated from code and served at runtime:

| URL | What |
|---|---|
| `/api/v1/openapi.json` | OpenAPI 3.0.3 document (use for client codegen) |
| `/api/v1/docs` | Interactive Swagger UI (disabled in production unless `ENABLE_API_DOCS=true`) |

`src/docs/openapi.js` is the source of truth, and `tests/openapi.test.js` asserts
it matches the mounted Express routes **in both directions** — a new route that
is not documented, or a documented route that no longer exists, fails the suite.
The human-readable narrative contract remains in `docs/API-CONTRACT.md`.

### API surface (summary)

88 operations across auth, users, departments, event categories, events,
registrations, payments, tickets, attendance, committees, tours, notifications,
reports and media. See `/api/v1/openapi.json` for the authoritative list.

All responses use the envelope `{ success, message, data, meta }`; errors use `{ success: false, message, code, errors? }`.

### Database setup

Requires PostgreSQL and a `DATABASE_URL`.

```bash
npx prisma migrate deploy   # apply migrations
npm run prisma:seed         # idempotent: 7 roles + 6 categories
```

Health checks: `/api/v1/health` (liveness, no DB) and `/api/v1/health/ready`
(readiness, touches the DB).

### Testing

```bash
npm test
# → 8 files, 49 tests (health, readiness, validation, authorization, pagination,
#   permissions, request-id/error-handling, environment validation)
```

Tests run against the assembled Express app via Supertest; no external services required at this stage.

Never commit `.env` or any real secret.

## Documentation index

| Document | Purpose |
|---|---|
| [docs/HANDOVER.md](docs/HANDOVER.md) | **Start here.** Feature status, auth flow, permissions, errors, uploads, pagination. |
| [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md) | **Top-level product source of truth.** |
| [docs/PRD.md](docs/PRD.md) | Product requirements, scope, MVP vs post-MVP. |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Modules, layers, boundaries, technical decisions. |
| [docs/WORKFLOWS.md](docs/WORKFLOWS.md) | Event, registration, payment, ticket, check-in workflows and state machines. |
| [docs/ROLE-PERMISSIONS.md](docs/ROLE-PERMISSIONS.md) | Role scopes and the permission matrix. |
| [docs/ERD.md](docs/ERD.md) | Proposed data model (ERD, data dictionary, constraints). |
| [docs/API-CONTRACT.md](docs/API-CONTRACT.md) | Proposed REST endpoints, validation, errors, pagination. |
| [docs/STATE-TRANSITIONS.md](docs/STATE-TRANSITIONS.md) | Legal state transitions and concurrency/idempotency rules. |
| [docs/INTEGRATION-REVIEW.md](docs/INTEGRATION-REVIEW.md) | End-to-end review findings and their fixes. |
| [docs/SECURITY-AUDIT.md](docs/SECURITY-AUDIT.md) | Security review: findings, reproductions, fixes. |
| [docs/SECURITY-HARDENING.md](docs/SECURITY-HARDENING.md) | Standards pass, dependency audit, open gaps. |
| [docs/MUST-DO-IMPLEMENTATION.md](docs/MUST-DO-IMPLEMENTATION.md) | OpenAPI + shared rate-limit store; what remains. |
| [docs/DEVELOPMENT-PLAN.md](docs/DEVELOPMENT-PLAN.md) | Milestones, tasks, and current status. |
| [docs/DECISIONS.md](docs/DECISIONS.md) | Decision log: confirmed, proposed, open. |
| [AI_AGENT_PROMPT_PACK.md](AI_AGENT_PROMPT_PACK.md) | Step-by-step build prompts and approval gates. |

Additional docs required by `PROJECT_CONTEXT.md` §13 and still to be created: `docs/ERD.md`, `docs/API-CONTRACT.md`, `docs/CHANGELOG.md`, `docs/STATE-TRANSITIONS.md` (see DEVELOPMENT-PLAN).

## Working rules for contributors and AI agents `[CONFIRMED]`

- Read `PROJECT_CONTEXT.md` before changing anything.
- Work only on the requested scope; prefer small, reviewable changes.
- Do not invent university policies, payment rules, or role permissions. If unclear, stop and ask.
- Do not silently change the database schema, business rules, or API contracts.
- Enforce authorization on the server; never rely on client-side checks.
- Never claim a test passed unless it was actually run and passed.
- Keep this documentation aligned with what is actually implemented.
