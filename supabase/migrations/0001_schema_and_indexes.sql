-- ============================================================================
-- AeroDesk CRM — Migration 0001: Core Schema, Constraints & Indexes
-- Pool-based Email Recipient Cluster Model:
--   PASSENGER pool = IATA + Non-IATA combined (default 165 emails/cluster, PAX-01..PAX-18)
--   CARGO pool     = Cargo only              (default 145 emails/cluster, CGO-01..CGO-04)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 1. Profiles (linked 1:1 with auth.users; admin creates/invites users)
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin', 'staff', 'boss')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Application Settings (singleton row in Postgres; no browser business storage)
CREATE TABLE IF NOT EXISTS public.app_settings (
  id text PRIMARY KEY DEFAULT 'singleton' CHECK (id = 'singleton'),
  cluster_size_by_pool jsonb NOT NULL DEFAULT '{"PASSENGER": 165, "CARGO": 145}'::jsonb,
  naming_pattern_by_pool jsonb NOT NULL DEFAULT '{"PASSENGER": "PAX-{NUM}", "CARGO": "CGO-{NUM}"}'::jsonb,
  small_city_threshold int NOT NULL DEFAULT 10,
  expiry_warn_days int NOT NULL DEFAULT 7,
  templates jsonb NOT NULL DEFAULT '[]'::jsonb,
  overlap_stats jsonb NOT NULL DEFAULT '{"passengerDuplicatesMerged": 0, "nonIataRawActive": 0, "nonIataResolvedToIata": 0, "cargoOverlapResolved": 0, "lastResolvedAt": null}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL
);

INSERT INTO public.app_settings (id) VALUES ('singleton') ON CONFLICT (id) DO NOTHING;

-- 3. Clusters (strictly isolated per RECIPIENT POOL: PASSENGER or CARGO)
--    PASSENGER clusters hold both IATA and Non-IATA email recipients.
--    CARGO clusters hold only Cargo email recipients.
CREATE TABLE IF NOT EXISTS public.clusters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  pool text NOT NULL CHECK (pool IN ('PASSENGER', 'CARGO')),
  name text NOT NULL,
  city text NOT NULL DEFAULT 'Multi-City',
  size_limit int NOT NULL DEFAULT 165 CHECK (size_limit >= 5 AND size_limit <= 500),
  whatsapp_ref text NOT NULL DEFAULT '',
  owner_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pool, name)
);

-- 4. Agents (BSP-PK IATA, TAAP Non-IATA, ACAAP Cargo companies)
CREATE TABLE IF NOT EXISTS public.agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  list text NOT NULL CHECK (list IN ('IATA', 'NON_IATA', 'CARGO')),
  pool text GENERATED ALWAYS AS (CASE WHEN list = 'CARGO' THEN 'CARGO' ELSE 'PASSENGER' END) STORED,
  code text NOT NULL,
  name text NOT NULL,
  company_group_key text,
  city text NOT NULL DEFAULT 'Unspecified',
  region_zone text,
  agent_type text,
  class text,
  contact_person text DEFAULT '',
  designation text DEFAULT '',
  phone text DEFAULT '',
  cell text DEFAULT '',
  address text DEFAULT '',
  register_date text DEFAULT '',
  final_status text NOT NULL DEFAULT 'Active' CHECK (final_status IN ('Active', 'Doubtful', 'Dead', 'No Email')),
  source_notes text DEFAULT '',
  notes text DEFAULT '',
  meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Primary cluster reference (kept in sync with primary email recipient for quick agent/EMD lookup)
  cluster_id uuid REFERENCES public.clusters(id) ON DELETE SET NULL,
  is_active boolean GENERATED ALWAYS AS (final_status = 'Active') STORED,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  UNIQUE (list, code)
);

-- 5. Agent Contacts (THE UNIT OF A CLUSTER: each email recipient belongs to <= 1 cluster in its pool)
CREATE TABLE IF NOT EXISTS public.agent_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id uuid NOT NULL REFERENCES public.agents(id) ON DELETE CASCADE,
  list text NOT NULL CHECK (list IN ('IATA', 'NON_IATA', 'CARGO')),
  pool text GENERATED ALWAYS AS (CASE WHEN list = 'CARGO' THEN 'CARGO' ELSE 'PASSENGER' END) STORED,
  cluster_id uuid REFERENCES public.clusters(id) ON DELETE SET NULL,
  source_cluster_name text DEFAULT '',
  email text DEFAULT '',
  phone text DEFAULT '',
  cell text DEFAULT '',
  contact_person text DEFAULT '',
  designation text DEFAULT '',
  is_primary boolean NOT NULL DEFAULT false,
  email_status text DEFAULT '',
  final_status text NOT NULL DEFAULT 'Active' CHECK (final_status IN ('Active', 'Doubtful', 'Dead', 'No Email')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 6. Cluster Change History (full audit trail of every email assignment, move, or rebuild)
CREATE TABLE IF NOT EXISTS public.cluster_change_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id uuid REFERENCES public.agent_contacts(id) ON DELETE SET NULL,
  agent_id uuid REFERENCES public.agents(id) ON DELETE SET NULL,
  email text NOT NULL DEFAULT '',
  list text NOT NULL CHECK (list IN ('IATA', 'NON_IATA', 'CARGO')),
  pool text NOT NULL CHECK (pool IN ('PASSENGER', 'CARGO')),
  old_cluster_id uuid REFERENCES public.clusters(id) ON DELETE SET NULL,
  old_cluster_name text NOT NULL DEFAULT 'Unassigned',
  new_cluster_id uuid REFERENCES public.clusters(id) ON DELETE SET NULL,
  new_cluster_name text NOT NULL DEFAULT 'Unassigned',
  reason text NOT NULL DEFAULT 'manual_move',
  changed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  changed_at timestamptz NOT NULL DEFAULT now()
);

-- 7. EMDs
CREATE TABLE IF NOT EXISTS public.emds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  emd_number text NOT NULL,
  agent_id uuid NOT NULL REFERENCES public.agents(id) ON DELETE CASCADE,
  cluster_id uuid REFERENCES public.clusters(id) ON DELETE SET NULL,
  list text NOT NULL CHECK (list IN ('IATA', 'NON_IATA', 'CARGO')),
  airline text NOT NULL DEFAULT 'PK - PIA',
  reference_awb text DEFAULT '',
  amount numeric(14, 2) NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT 'PKR',
  issue_date date NOT NULL DEFAULT current_date,
  valid_until date NOT NULL,
  status text NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Used', 'Expired', 'Refunded', 'Cancelled')),
  remarks text DEFAULT '',
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (emd_number, list)
);

-- 8. EMD Status Audit History (automatically populated by trigger)
CREATE TABLE IF NOT EXISTS public.emd_status_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  emd_id uuid NOT NULL REFERENCES public.emds(id) ON DELETE CASCADE,
  old_status text,
  new_status text NOT NULL,
  changed_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  changed_at timestamptz NOT NULL DEFAULT now(),
  note text DEFAULT ''
);

-- 9. Post Batches (Two channels: PASSENGER for PAX clusters, CARGO for CGO clusters)
CREATE TABLE IF NOT EXISTS public.post_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_date date NOT NULL DEFAULT current_date,
  channel text NOT NULL CHECK (channel IN ('PASSENGER', 'CARGO')),
  title text DEFAULT '',
  body text NOT NULL,
  created_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 10. Post Deliveries (per-cluster tracking per batch; strictly pool-scoped)
CREATE TABLE IF NOT EXISTS public.post_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id uuid NOT NULL REFERENCES public.post_batches(id) ON DELETE CASCADE,
  cluster_id uuid NOT NULL REFERENCES public.clusters(id) ON DELETE CASCADE,
  pool text NOT NULL CHECK (pool IN ('PASSENGER', 'CARGO')),
  status text NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Sent')),
  sent_at timestamptz,
  sent_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  UNIQUE (batch_id, cluster_id)
);

-- 11. Daily Staff Updates ("Today's EMD update done" sign-off per list)
CREATE TABLE IF NOT EXISTS public.daily_updates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  update_date date NOT NULL DEFAULT current_date,
  list text NOT NULL CHECK (list IN ('IATA', 'NON_IATA', 'CARGO')),
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  emds_checked int NOT NULL DEFAULT 0,
  emds_changed int NOT NULL DEFAULT 0,
  note text DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 12. Daily Snapshots (30-day trend history per list)
CREATE TABLE IF NOT EXISTS public.daily_snapshots (
  snapshot_date date NOT NULL,
  list text NOT NULL CHECK (list IN ('IATA', 'NON_IATA', 'CARGO')),
  active_agents int NOT NULL DEFAULT 0,
  clusters int NOT NULL DEFAULT 0,
  active_emds int NOT NULL DEFAULT 0,
  expiring_7d int NOT NULL DEFAULT 0,
  expired int NOT NULL DEFAULT 0,
  used int NOT NULL DEFAULT 0,
  refunded int NOT NULL DEFAULT 0,
  cancelled int NOT NULL DEFAULT 0,
  posts_sent int NOT NULL DEFAULT 0,
  posts_pending int NOT NULL DEFAULT 0,
  PRIMARY KEY (snapshot_date, list)
);

-- 13. Activity Log (populated automatically by DB triggers)
CREATE TABLE IF NOT EXISTS public.activity_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  at timestamptz NOT NULL DEFAULT now(),
  user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text,
  summary text NOT NULL
);

-- ============================================================================
-- INDEXES (B-tree for filters/joins + GIN pg_trgm for fast search on 3,500+ rows)
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_agents_list_cluster_city_status
  ON public.agents (list, cluster_id, city, final_status);
CREATE INDEX IF NOT EXISTS idx_agents_pool_status
  ON public.agents (pool, final_status);
CREATE INDEX IF NOT EXISTS idx_agents_list_group_key
  ON public.agents (list, company_group_key);
CREATE INDEX IF NOT EXISTS idx_agents_name_trgm
  ON public.agents USING gin (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_agents_code_trgm
  ON public.agents USING gin (code gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_agent_contacts_agent_id
  ON public.agent_contacts (agent_id);
CREATE INDEX IF NOT EXISTS idx_agent_contacts_pool_cluster_status
  ON public.agent_contacts (pool, cluster_id, final_status);
CREATE INDEX IF NOT EXISTS idx_agent_contacts_list_status
  ON public.agent_contacts (list, final_status);
CREATE INDEX IF NOT EXISTS idx_agent_contacts_email_lower
  ON public.agent_contacts (lower(trim(email)));
CREATE INDEX IF NOT EXISTS idx_agent_contacts_email_trgm
  ON public.agent_contacts USING gin (email gin_trgm_ops);

-- Enforce: same active/doubtful email appears ONLY ONCE per pool (Passenger or Cargo)
CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_contacts_pool_email_unique
  ON public.agent_contacts (pool, lower(trim(email)))
  WHERE final_status IN ('Active', 'Doubtful') AND coalesce(trim(email), '') <> '';

CREATE INDEX IF NOT EXISTS idx_clusters_pool_name
  ON public.clusters (pool, name);

CREATE INDEX IF NOT EXISTS idx_cluster_change_history_changed_at
  ON public.cluster_change_history (changed_at DESC);
CREATE INDEX IF NOT EXISTS idx_cluster_change_history_pool
  ON public.cluster_change_history (pool, changed_at DESC);

CREATE INDEX IF NOT EXISTS idx_emds_list_status_valid_agent
  ON public.emds (list, status, valid_until, agent_id);
CREATE INDEX IF NOT EXISTS idx_emds_updated_at
  ON public.emds (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_emds_number_trgm
  ON public.emds USING gin (emd_number gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_emd_history_emd_changed
  ON public.emd_status_history (emd_id, changed_at DESC);

CREATE INDEX IF NOT EXISTS idx_post_batches_date_channel
  ON public.post_batches (post_date DESC, channel);
CREATE INDEX IF NOT EXISTS idx_post_deliveries_cluster_status
  ON public.post_deliveries (cluster_id, status);
CREATE INDEX IF NOT EXISTS idx_post_deliveries_pool
  ON public.post_deliveries (pool, status);
CREATE INDEX IF NOT EXISTS idx_post_deliveries_batch
  ON public.post_deliveries (batch_id);

CREATE INDEX IF NOT EXISTS idx_daily_updates_date_list
  ON public.daily_updates (update_date DESC, list);
CREATE INDEX IF NOT EXISTS idx_activity_log_at
  ON public.activity_log (at DESC);
