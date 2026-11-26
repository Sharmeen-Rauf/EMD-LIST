# AeroDesk CRM — Live Shared Airline Sales & Support CRM

A shared, live team CRM powered by **React + Vite + TypeScript + Tailwind CSS + Supabase (Postgres, Auth, Row Level Security, Realtime)** and deployable to **Vercel**.

- **Zero browser-local business data**: All agents, clusters, EMDs, history, posts, snapshots, and audit logs live strictly in Supabase Postgres (only the UI light/dark theme is stored locally).
- **Live Realtime sync**: When staff update an EMD status, mark a cluster post sent, or submit today's EMD update, the Boss Dashboard refreshes automatically in real time with a pulsing **Live** indicator.
- **Role-based security (Auth + RLS)**:
  - `admin`: Full access, manage user roles, import Excel files, change settings, delete records, capture manual snapshots.
  - `staff`: Add/edit agents, clusters, EMDs, mark posts sent, submit daily EMD updates, import Excel; **cannot delete records or manage users**.
  - `boss`: **Strict read-only** across all screens (Dashboard, live activity feed, all lists, filters, search, PDF print, and Excel exports) — enforced in both UI and Postgres RLS.
  - Anonymous visitors: **Zero access** to any table or view.

---

## 1. Create Your Supabase Project

1. Sign in at [supabase.com](https://supabase.com) and click **New Project**.
2. Choose a region close to your team (e.g., Mumbai / Singapore / Frankfurt) and set a strong database password.
3. Wait ~1 minute for Postgres to initialize.
4. Go to **Project Settings → API** and copy ONLY:
   - **Project URL** (`VITE_SUPABASE_URL`)
   - **anon public key** (`VITE_SUPABASE_ANON_KEY`)
   > ⚠️ **NEVER** copy or expose the `service_role` key in `.env`, frontend code, Vercel, or Git.

---

## 2. Run SQL Migrations (Schema, Triggers, Views & RLS)

Open **Supabase Dashboard → SQL Editor** and execute the 7 migrations in exact order:

1. `supabase/migrations/0001_schema_and_indexes.sql` — Creates all 13 core tables (pool-scoped `clusters`, email-level `agent_contacts.cluster_id`, `cluster_change_history`), unique per-pool email constraints, B-tree indexes, and `pg_trgm` GIN search indexes.
2. `supabase/migrations/0002_triggers_and_snapshots.sql` — Installs audit triggers, automatic `emd_status_history` & `cluster_change_history` logging, automatic `activity_log` triggers, same-pool cluster guard (`PAX ↔ PAX`, `CGO ↔ CGO`), Passenger/Cargo post channel guard, `find_cluster_with_free_space()` RPC, `take_daily_snapshot()` RPC, and Realtime publication.
3. `supabase/migrations/0003_views.sql` — Creates `security_invoker = true` reporting views for the Dashboard (`v_dashboard_list_summary`, `v_dashboard_pool_summary`, `v_cluster_stats`, `v_emd_status_split`, `v_agents_by_city`, `v_today_daily_updates`, `v_changes_today`, `v_cross_list_duplicate_emails`).
4. `supabase/migrations/0004_rls_policies.sql` — Revokes `anon` access, enables Row Level Security on every table, and installs strict `admin` / `staff` / `boss` policies.
5. `supabase/migrations/0005_command_center_and_post_studio.sql` — Adds `post_batches.caption`, `post_deliveries` delivery metadata, `post_assets` table, private Supabase Storage bucket **`post-assets`** with authenticated read / admin+staff write RLS policies, and the `cluster_overview` view.
6. `supabase/migrations/0006_multi_post_day.sql` — Adds multi-post daily scheduling (`sort_order`, `scheduled_time`), non-destructive post cancellation (`is_cancelled`), unified 1-query **`post_cluster_matrix`** view, updated multi-post `cluster_overview`, and Boss Stats views (`v_daily_delivery_stats_30d`, `v_staff_delivery_performance`, `v_deliveries_per_hour_today`).
7. `supabase/migrations/0007_desks_and_airlines.sql` — Adds **`profiles.desk`** (`'PASSENGER' | 'CARGO' | 'BOTH'`), **`public.airlines`** table + Batik Air / Emirates SkyCargo starter seed + RLS, `post_batches.airline_id` & `campaign`, Postgres desk-isolation triggers (preventing Passenger/Cargo desk cross-posting), human-readable delivery activity log entries, updated `post_cluster_matrix`, and Boss read-only **`v_airline_analytics`** view.

*(Optional)* If you want fake **DEMO** records to preview before importing real data, run `supabase/seed_demo.sql`. **Never commit real agent spreadsheets or secrets to Git.**

*(Optional Automatic Nightly Snapshots)* Enable the `pg_cron` extension in **Database → Extensions**, then run:
```sql
SELECT cron.schedule(
  'aerodesk-daily-snapshot',
  '55 23 * * *',
  $$SELECT public.take_daily_snapshot(current_date);$$
);
```
Admins can also click **Take Snapshot Now** anytime on the Dashboard or Settings page.

---

## 3. Disable Public Sign-Up & Create Users (Admin, Staff, Boss)

1. In Supabase Dashboard, go to **Authentication → Providers → Email** and **DISABLE "Enable new user signups"** (so nobody on the internet can register themselves).
2. Go to **Authentication → Users → Add user → Create new user**:
   - Create your first **Admin** user (e.g. `admin@airline.com`), check **Auto Confirm User**, and copy their **User UID**.
3. Run this SQL in **SQL Editor** to provision their profile:
   ```sql
   INSERT INTO public.profiles (id, full_name, role)
   VALUES ('<PASTE_ADMIN_USER_UID>', 'Ayesha Siddiqui', 'admin');
   ```
4. Repeat Step 2 & 3 for **Staff** (with their assigned `desk`) and **Boss** users:
   ```sql
   INSERT INTO public.profiles (id, full_name, role, desk) VALUES
     ('<QURBAN_USER_UID>', 'Qurban', 'staff', 'PASSENGER'),
     ('<SUBHAN_USER_UID>', 'Subhan', 'staff', 'CARGO'),
     ('<BOSS_USER_UID>',   'Boss',   'boss',  NULL);
   ```
5. Once logged in as Admin, you can adjust any team member's role and desk directly inside **Settings → Team Accounts, Roles & Desks**.

---

## 4. Run Locally

```bash
cp .env.example .env
# Edit .env and paste VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY

npm install
npm run dev
```
*(On Windows PowerShell where `npm.ps1` is restricted, run `npm.cmd install` and `npm.cmd run dev`.)*

---

## 5. Deploy Frontend to Vercel

1. Push this repository to GitHub/GitLab (verify `.env` and `*.xlsx` are ignored by `.gitignore`).
2. Import the repository in [vercel.com](https://vercel.com) (Framework Preset: **Vite**).
3. In Vercel **Project Settings → Environment Variables**, add ONLY:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
4. Deploy! `vercel.json` handles SPA routing automatically. The link can be shared with your team — all data remains protected by Supabase Auth + Row Level Security.

---

## 6. Recipient Pool Cluster Model & Importing Your Real Excel Files

AeroDesk uses **two isolated recipient pools** where the unit of every cluster is an **email recipient (BCC batch)**:

- **Passenger Pool (`PASSENGER`)**: Combines **IATA + Non-IATA** emails in the same clusters (default **165 emails/cluster**, `PAX-01..PAX-18` for ~2,967 emails). Each email retains its `Type` tag (`IATA` / `Non-IATA`) for filtering, counting, and Excel export. Duplicate emails across IATA & Non-IATA are merged once with the **`IATA`** tag preserved.
- **Cargo Pool (`CARGO`)**: **Cargo** emails only (default **145 emails/cluster**, `CGO-01..CGO-04` for ~577 emails).
- **Daily Posts**: ONE Passenger Post goes to all `PAX` clusters (18 deliveries) and ONE Cargo Post goes to all `CGO` clusters (4 deliveries) = **22 deliveries/day**. Cross-pool posts are blocked in both UI and Postgres triggers.
- **Preserves Your Running System**: On import, map your existing `Cluster` / `Group No` column to load your exact running clusters without re-clustering. Brand-new emails auto-place into the smallest cluster below `size_limit` (never exceeding the limit; warns & offers creating `PAX-19`/`CGO-05` if all clusters are full). Explicit **Rebuild Clusters** requires reviewing a before/after preview and confirmation, and every email move is logged in `cluster_change_history`.

---

## 7. Daily Team Workflow

- **Staff**: Open **Daily EMD Update**, filter by list (`IATA` / `Non-IATA` / `Cargo`), update statuses inline or via **Bulk-Paste EMD Numbers** (conflict-safe optimistic concurrency via `updated_at`), then click **Submit Today's Update**.
- **Boss**: Open **Dashboard** anytime (no reload needed!) to see:
  - Green/Red **"Today's Update Status"** per list (who updated and when)
  - **"Changes Today"** summary & **"Latest Live Activity Feed"** (last 30 events)
  - **30-Day Trends** from `daily_snapshots`
  - **Today's Post Tracker** (Passenger vs Cargo channels)
  - One-click **7-sheet Excel exports** (`Summary`, `Clusters`, `Agents`, `EMD Status`, `EMD History`, `Posts Log`, `Today Tracker`) per list or all 3 at once.
