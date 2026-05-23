# AI Developer Guide

This file is for AI coding agents working in this repository. Human setup and product context live in [README.md](./README.md) and `docs/`.

## Project Summary

Nomandi Finance Local SaaS is a local-first finance MVP for small Chinese manufacturing, sales, and ecommerce businesses. It is a single-page React app backed by an Express API and SQLite database.

Core rule: keep the app runnable locally with one install and one dev command. Do not add mandatory cloud services, hosted databases, or external SaaS dependencies to the default path.

## Main Commands

```bash
npm install
npm run dev
npm run build
npm test
npm run seed:reset
```

`npm run dev` starts both the API and Vite. The API defaults to <http://localhost:8787/api>, and the frontend defaults to <http://localhost:5173>.

## Code Map

- `src/App.jsx`: React shell, navigation, page components, and most client workflows.
- `src/api.js`: shared API wrapper, JWT storage, login/logout handling.
- `src/styles.css`: application styling.
- `server/index.js`: Express routes, business operations, report calculations, risk checks, imports, backups.
- `server/database.js`: SQLite schema, migrations, seed data, helper exports.
- `server/reset.js`: local seed reset entrypoint.
- `test/api.test.js`: end-to-end API tests against a temporary SQLite database.
- `docs/ARCHITECTURE.md`: information architecture, schema overview, API list, and workflows.
- `docs/DELIVERY_TODO.md`: delivered MVP scope and test expectations.

## Data Rules

- Runtime data is local SQLite. Default path is `data/nomandi-finance.db`.
- Tests must use `DB_PATH` under `test/.tmp` and must not mutate the developer database.
- Do not commit SQLite files, WAL/SHM files, backups, `.env`, `dist`, or `node_modules`.
- Seed data is created automatically when the database is empty.

## Business Invariants

- Approved vouchers are the source for formal financial reports.
- Draft or void vouchers must not affect official report totals.
- Voucher approval requires balanced debit and credit totals and at least two lines.
- Important state changes need audit log entries.
- Owner-readonly users must not be allowed to mutate business data.
- CSV imports should preserve raw rows and mark invalid rows without blocking valid rows.
- Risk checks should explain source, severity, and recommended action.

## Security Notes

- `NMD2026!` is a demo password only.
- The fallback JWT secret is for local development only. Public or production deployments must set `JWT_SECRET`.
- Avoid logging request bodies that may contain financial or personal data.
- Before publishing, scan for tokens, private keys, real credentials, and local database files.

## Testing Guidance

Run at least:

```bash
npm test
npm run build
```

Broaden test coverage when changing:

- SQLite schema or seed data.
- Voucher approval, report calculations, tax calculations, or risk checks.
- Auth, roles, write permission enforcement, audit logs, imports, backup/restore.

When frontend behavior changes, run the dev server and verify affected pages in a browser. Check that navigation does not white-screen and console output is clean.

## Implementation Style

- Prefer existing patterns in `server/index.js` and `src/App.jsx` before introducing new abstractions.
- Keep changes scoped. This project is an MVP, so avoid broad refactors that do not directly improve the requested behavior.
- Use explicit Chinese UI labels consistent with the current product language.
- Keep financial behavior traceable and explainable over clever.
- If adding a new persisted concept, document it in `docs/ARCHITECTURE.md` and cover it in `test/api.test.js`.
