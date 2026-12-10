<p align="center">
  <img src="./src/docs/banner.png" alt="INNO Department Evaluation" width="100%" />
</p>

<h1 align="center">INNO Department Evaluation</h1>

<p align="center">
  Internal cross-department evaluation platform built for INNO JSC.<br/>
  Quarterly peer reviews, auto-scored KPIs, role-based dashboards, and full-period archiving.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Next.js-16-black?logo=next.js&logoColor=white" alt="Next.js" />
  <img src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white" alt="React" />
  <img src="https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/PostgreSQL-17-4169E1?logo=postgresql&logoColor=white" alt="PostgreSQL" />
  <img src="https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?logo=tailwindcss&logoColor=white" alt="Tailwind CSS" />
</p>

---

## Overview

INNO Department Evaluation manages quarterly cross-department performance reviews. Departments evaluate each other against weighted criteria, leadership reviews regional aggregate results, and super-admins archive completed periods into downloadable ZIP reports.

The system supports two geographic regions (**Miền Bắc / Miền Nam**) with separate criteria sets, and three distinct user roles with tailored dashboards.

---

## Features

### Roles & Access

| Role | Capabilities |
|---|---|
| **Super Admin** | Full access — manage periods, criteria, evaluation matrix, view all results, archive periods |
| **Leadership** | View regional evaluation progress, per-department per-criterion averages, submit own evaluations |
| **Department** | Submit evaluations for assigned peers, track own progress, view received scores by criterion |

### Core Modules

**Evaluation Periods**
- Create and manage quarterly periods (Quý 1–4) with date ranges
- Status lifecycle: `draft → open → closed`
- **Archive**: exports styled HTML report, Excel results, criteria CSV, and raw data archive into a single ZIP, then purges all period data

**Criteria Management**
- Weighted criteria per period, per region (Miền Bắc / Miền Nam)
- Two input types: `manual` (peer-scored) and `auto` (pulled from external sources)
- Auto-score sources: timesheets, 1Office, Gitiho, Google Sheets, and more
- Import criteria from CSV; download blank template

**Evaluation Matrix**
- Super-admin configures which departments evaluate which (upper-triangle constraint enforced)
- Departments self-select peers during the draft phase and commit their selection
- Matrix lock prevents changes once the period is open

**Evaluations**
- Criterion-by-criterion scoring with optional notes
- Auto-scored criteria display pre-calculated values (read-only)
- Draft saving; explicit submit action
- Region tabs for super-admin to switch between Miền Bắc and Miền Nam

**Results & Rankings**
- Department rankings with average total scores
- Per-evaluator score breakdown for super-admin
- Export as styled HTML report or Excel (.xls)

**Status Dashboard**
- Real-time completion tracking per department and per leader
- Period-level progress bar (submitted / draft / not started)
- **Department view**: outgoing submission status + per-criterion average scores received
- **Leadership view**: personal submission card + regional per-dept per-criterion averages table

**Year / Quarter Period Filter**
- Consistent dropdown filter (year + quarter) across all dashboard pages — Criteria, Evaluate, Matrix, Status, and Results

**Report / Dispute System**
- Departments can dispute an evaluation result
- Accepted disputes remove the evaluation from both directions of the matrix

**Notifications**
- In-app notification bell with unread badge
- Triggered on reports, period status changes, and evaluation submissions

---

## Tech Stack

| Layer | Technology |
|---|---|
| Framework | [Next.js 16](https://nextjs.org/) — App Router, Server Components, Server Actions |
| UI | React 19, Tailwind CSS v4, Lucide React |
| Auth | [NextAuth v5](https://authjs.dev/) — OTP email login via [Resend](https://resend.com/) |
| Database | PostgreSQL 17 (self-hosted on Coolify), accessed via [postgres.js](https://github.com/porsager/postgres) |
| User sync | Google Sheets API (service account) |
| Export | JSZip, custom HTML / XLS generation |
| Language | TypeScript 5 |

---

## Getting Started

### Prerequisites

- Node.js 18+
- A PostgreSQL 15+ database (production: Coolify; local: `docker run -p 5432:5432 -e POSTGRES_PASSWORD=postgres postgres:17`)
- A [Resend](https://resend.com/) account for OTP emails
- A Google Cloud service account with Sheets API enabled (for user sync)

### Installation

```bash
git clone https://github.com/Saladdua/inno-department-evaluation.git
cd inno-department-evaluation
npm install
```

### Environment Variables

Create `.env.local` at the project root:

```env
# ── PostgreSQL ────────────────────────────────────────────────────────
DATABASE_URL=postgres://postgres:<password>@<host>:5432/postgres?sslmode=require
DATABASE_POOL_MAX=5                  # optional, connections per server instance

# ── NextAuth ──────────────────────────────────────────────────────────
AUTH_SECRET=<random-secret>          # openssl rand -base64 32
AUTH_URL=http://localhost:3000

# ── Resend (OTP email) ────────────────────────────────────────────────
RESEND_API_KEY=<resend-api-key>
EMAIL_FROM=noreply@yourdomain.com

# ── Google Sheets (user sync) ─────────────────────────────────────────
GOOGLE_SHEET_ID=<spreadsheet-id>
GOOGLE_SERVICE_ACCOUNT_EMAIL=<service-account-email>
GOOGLE_PRIVATE_KEY=<private-key>

# ── Branding (optional) ───────────────────────────────────────────────
NEXT_PUBLIC_COMPANY_LOGO_URL=https://your-cdn.com/logo.png
```

> `service-account.json` is git-ignored. Never commit credentials.

### Database

Create the schema on an empty database:

```bash
psql "$DATABASE_URL" -f db/schema.sql
```

`db/schema.sql` is the schema generated from the last Supabase backup. Later
changes live in `db/migrations/` and are applied in file-name order with `psql`:

```bash
for f in db/migrations/*.sql; do psql "$DATABASE_URL" -f "$f"; done
```

### Organisation changes (đơn vị ngừng hoạt động)

From Q3/2026 the company is evaluated by *trung tâm* instead of the old
*phòng ban*. Units and accounts are never deleted when the structure changes:
every score table references `departments` with `ON DELETE CASCADE`, so a
delete would wipe that unit's history. Instead:

- `departments.is_active = false` retires a unit. Running periods, the matrix,
  the evaluation form and the close-period check use active units only; a closed
  period shows the units that took part in it.
- `users.is_active = false` locks an account (no OTP, session ends within a minute).
- `converted_scores` holds earlier quarters' scores converted to the new units.
  The yearly ranking uses them; quarterly results keep the real scores.

### Run

```bash
npm run dev
# → http://localhost:3000
```

### Build for Production

```bash
npm run build
npm start
```

---

## Deployment

Both the app and PostgreSQL run on Coolify (`https://danhgiaquy.innojsc.com`),
project **inno-department-evaluation**:

- **inno-evaluation-db** — PostgreSQL 17, SSL on. The server firewall blocks
  container ports from the internet, so the DB is only reachable from the
  Coolify network (and via SSH on the server).
- **inno-department-evaluation** — built from the `Dockerfile` (Next.js
  `standalone` output, port 3000, healthcheck `GET /login` on `127.0.0.1`).
  Env vars: `DATABASE_URL` (Coolify *internal* URL), `AUTH_SECRET`, `AUTH_URL`,
  `AUTH_TRUST_HOST=true`, `SMTP_*` (Gmail SMTP + App Password), optional `GOOGLE_*`
  and `NEXT_PUBLIC_COMPANY_LOGO_URL` (build-time).

Redeploy from the Coolify UI after pushing to the tracked branch.

#### Migrating data from a Supabase backup

Supabase backups (`db_cluster-*.backup.gz`) are full-cluster dumps containing
Supabase-internal schemas. Extract only the app's `public` schema and data:

```bash
node scripts/extract-supabase-dump.mjs db_cluster-XX.backup.gz db-restore/restore.sql
# copy restore.sql to the server, then restore into the empty Coolify database:
docker exec -i <db-container> psql -U inno -d inno_evaluation -v ON_ERROR_STOP=1 < restore.sql
```

(`db-restore/` is git-ignored because it contains real data.)

---

## Project Structure

```
src/
├── app/
│   ├── api/                  # Route handlers (criteria, evaluate, matrix, period, reports…)
│   ├── dashboard/
│   │   ├── criteria/         # Period & criteria management
│   │   ├── evaluate/         # Evaluation form (with region tabs & auto scores)
│   │   ├── matrix/           # Evaluation matrix editor
│   │   ├── results/          # Rankings & detail view
│   │   └── status/           # Progress dashboard
│   ├── login/                # OTP authentication
│   └── actions/              # Server actions (period selection…)
├── auth.ts                   # NextAuth configuration
├── proxy.ts                  # Route protection (Next 16 proxy, Node runtime)
└── lib/
    ├── db.ts                 # PostgreSQL connection (postgres.js)
    ├── google-sheets.ts      # Sheets API client
    └── selected-period.ts    # Cookie-based active period helper
```

---

## Database Schema (key tables)

| Table | Description |
|---|---|
| `evaluation_periods` | Quarter/year periods with status and lock flags |
| `departments` | Department records with region assignment |
| `criteria` | Weighted criteria per period per region |
| `evaluation_matrix` | Which dept evaluates which (per period) |
| `matrix_commits` | Tracks dept matrix commitment |
| `evaluations` | Evaluation headers (evaluator → target, status, total score) |
| `evaluation_scores` | Per-criterion scores for each evaluation |
| `auto_scores` | Pre-calculated scores for auto-type criteria |
| `users` | Users with role (`super_admin`, `leadership`, `department`) and region |
| `report_requests` | Dispute requests between departments |
| `notifications` | In-app notification log |

---

## License

Internal use only — © INNO JSC. Not licensed for redistribution.
