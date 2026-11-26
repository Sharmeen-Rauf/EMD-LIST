-- >>> FILE: 0001_schema_and_indexes.sql <<<
-- ============================================================================
-- AeroDesk CRM â€” Migration 0001: Core Schema, Constraints & Indexes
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


-- >>> FILE: 0002_triggers_and_snapshots.sql <<<
-- ============================================================================
-- AeroDesk CRM â€” Migration 0002: Triggers, Integrity Guards, RPCs & Realtime
-- Enforces Pool Isolation (PASSENGER vs CARGO), logs email cluster moves,
-- maintains EMD audit history, and provides free-space cluster lookup RPC.
-- ============================================================================

-- 1. Automatically maintain updated_at, updated_by, created_by (table-safe, never references missing columns)
CREATE OR REPLACE FUNCTION public.trg_set_audit_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  IF TG_TABLE_NAME = 'emds' THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.created_by IS NULL THEN
        NEW.created_by := auth.uid();
      END IF;
      IF NEW.updated_by IS NULL THEN
        NEW.updated_by := auth.uid();
      END IF;
      NEW.updated_at := now();
    ELSIF TG_OP = 'UPDATE' THEN
      NEW.updated_at := now();
      NEW.updated_by := COALESCE(auth.uid(), NEW.updated_by);
    END IF;
  ELSE
    -- agents, app_settings (tables with updated_at + updated_by only)
    NEW.updated_at := now();
    NEW.updated_by := COALESCE(auth.uid(), NEW.updated_by);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_agents_audit ON public.agents;
CREATE TRIGGER trg_agents_audit
  BEFORE INSERT OR UPDATE ON public.agents
  FOR EACH ROW EXECUTE FUNCTION public.trg_set_audit_fields();

DROP TRIGGER IF EXISTS trg_emds_audit ON public.emds;
CREATE TRIGGER trg_emds_audit
  BEFORE INSERT OR UPDATE ON public.emds
  FOR EACH ROW EXECUTE FUNCTION public.trg_set_audit_fields();

DROP TRIGGER IF EXISTS trg_settings_audit ON public.app_settings;
CREATE TRIGGER trg_settings_audit
  BEFORE UPDATE ON public.app_settings
  FOR EACH ROW EXECUTE FUNCTION public.trg_set_audit_fields();

-- 2. Integrity Guard: Agent Contacts (email recipients) can ONLY belong to a cluster in the SAME POOL
CREATE OR REPLACE FUNCTION public.trg_enforce_contact_same_pool_cluster()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_agent_list text;
  v_expected_pool text;
  v_cluster_pool text;
BEGIN
  SELECT list INTO v_agent_list FROM public.agents WHERE id = NEW.agent_id;
  IF v_agent_list IS NOT NULL THEN
    NEW.list := v_agent_list;
  END IF;

  v_expected_pool := CASE WHEN NEW.list = 'CARGO' THEN 'CARGO' ELSE 'PASSENGER' END;

  IF NEW.cluster_id IS NOT NULL THEN
    SELECT pool INTO v_cluster_pool FROM public.clusters WHERE id = NEW.cluster_id;
    IF v_cluster_pool IS NULL THEN
      RAISE EXCEPTION 'Target cluster does not exist';
    END IF;
    IF v_cluster_pool <> v_expected_pool THEN
      RAISE EXCEPTION 'Cross-pool cluster violation: % recipient (% pool) cannot belong to a % cluster',
        NEW.list, v_expected_pool, v_cluster_pool;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_contacts_same_pool_cluster ON public.agent_contacts;
CREATE TRIGGER trg_contacts_same_pool_cluster
  BEFORE INSERT OR UPDATE OF cluster_id, list, agent_id ON public.agent_contacts
  FOR EACH ROW EXECUTE FUNCTION public.trg_enforce_contact_same_pool_cluster();

-- 2b. Integrity Guard: Agent primary cluster_id must also belong to the SAME POOL
CREATE OR REPLACE FUNCTION public.trg_enforce_agent_same_pool_cluster()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_expected_pool text;
  v_cluster_pool text;
BEGIN
  v_expected_pool := CASE WHEN NEW.list = 'CARGO' THEN 'CARGO' ELSE 'PASSENGER' END;

  IF NEW.cluster_id IS NOT NULL THEN
    SELECT pool INTO v_cluster_pool FROM public.clusters WHERE id = NEW.cluster_id;
    IF v_cluster_pool IS NULL THEN
      RAISE EXCEPTION 'Target cluster does not exist';
    END IF;
    IF v_cluster_pool <> v_expected_pool THEN
      RAISE EXCEPTION 'Cross-pool cluster violation: % agent cannot belong to a % cluster',
        NEW.list, v_cluster_pool;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_agents_same_list_cluster ON public.agents;
DROP TRIGGER IF EXISTS trg_agents_same_pool_cluster ON public.agents;
CREATE TRIGGER trg_agents_same_pool_cluster
  BEFORE INSERT OR UPDATE OF cluster_id, list ON public.agents
  FOR EACH ROW EXECUTE FUNCTION public.trg_enforce_agent_same_pool_cluster();

-- 2c. Automatic Cluster Change History + Activity Log when a contact email moves clusters
CREATE OR REPLACE FUNCTION public.trg_log_contact_cluster_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_old_name text := 'Unassigned';
  v_new_name text := 'Unassigned';
  v_pool text := CASE WHEN NEW.list = 'CARGO' THEN 'CARGO' ELSE 'PASSENGER' END;
  v_actor uuid := auth.uid();
BEGIN
  IF OLD.cluster_id IS DISTINCT FROM NEW.cluster_id THEN
    IF OLD.cluster_id IS NOT NULL THEN
      SELECT COALESCE(name, 'Unassigned') INTO v_old_name FROM public.clusters WHERE id = OLD.cluster_id;
    END IF;
    IF NEW.cluster_id IS NOT NULL THEN
      SELECT COALESCE(name, 'Unassigned') INTO v_new_name FROM public.clusters WHERE id = NEW.cluster_id;
    END IF;

    INSERT INTO public.cluster_change_history (
      contact_id, agent_id, email, list, pool,
      old_cluster_id, old_cluster_name,
      new_cluster_id, new_cluster_name,
      reason, changed_by
    ) VALUES (
      NEW.id, NEW.agent_id, COALESCE(NEW.email, ''), NEW.list, v_pool,
      OLD.cluster_id, v_old_name,
      NEW.cluster_id, v_new_name,
      'cluster_update', v_actor
    );

    INSERT INTO public.activity_log (user_id, action, entity_type, entity_id, summary)
    VALUES (
      v_actor,
      'MOVE',
      'agent_contacts',
      NEW.id::text,
      format('Moved %s (%s): %s â†’ %s', COALESCE(NULLIF(NEW.email, ''), NEW.contact_person, 'Recipient'), NEW.list, v_old_name, v_new_name)
    );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_contact_cluster_history ON public.agent_contacts;
CREATE TRIGGER trg_contact_cluster_history
  AFTER UPDATE OF cluster_id ON public.agent_contacts
  FOR EACH ROW EXECUTE FUNCTION public.trg_log_contact_cluster_change();

-- 3. Integrity Guard: Enforce PASSENGER vs CARGO Post Channel Isolation
CREATE OR REPLACE FUNCTION public.trg_enforce_post_channel_isolation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_channel text;
  v_cluster_pool text;
BEGIN
  SELECT channel INTO v_channel FROM public.post_batches WHERE id = NEW.batch_id;
  SELECT pool INTO v_cluster_pool FROM public.clusters WHERE id = NEW.cluster_id;

  IF v_cluster_pool IS NULL THEN
    RAISE EXCEPTION 'Cluster not found for post delivery';
  END IF;

  NEW.pool := v_cluster_pool;

  IF v_channel <> v_cluster_pool THEN
    RAISE EXCEPTION 'Channel violation: % cluster cannot receive a % Post', v_cluster_pool, v_channel;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_post_deliveries_channel_guard ON public.post_deliveries;
CREATE TRIGGER trg_post_deliveries_channel_guard
  BEFORE INSERT OR UPDATE ON public.post_deliveries
  FOR EACH ROW EXECUTE FUNCTION public.trg_enforce_post_channel_isolation();

-- 4. Automatic EMD Status History trigger
CREATE OR REPLACE FUNCTION public.trg_log_emd_status_history()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.emd_status_history (emd_id, old_status, new_status, changed_by, note)
    VALUES (NEW.id, NULL, NEW.status, COALESCE(auth.uid(), NEW.created_by), COALESCE(NULLIF(NEW.remarks, ''), 'EMD created'));
  ELSIF TG_OP = 'UPDATE' AND OLD.status IS DISTINCT FROM NEW.status THEN
    INSERT INTO public.emd_status_history (emd_id, old_status, new_status, changed_by, note)
    VALUES (NEW.id, OLD.status, NEW.status, COALESCE(auth.uid(), NEW.updated_by), COALESCE(NEW.remarks, ''));
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_emds_status_history ON public.emds;
CREATE TRIGGER trg_emds_status_history
  AFTER INSERT OR UPDATE OF status ON public.emds
  FOR EACH ROW EXECUTE FUNCTION public.trg_log_emd_status_history();

-- 5. Automatic Activity Log triggers (agents, emds, clusters, post_deliveries, daily_updates)
CREATE OR REPLACE FUNCTION public.trg_write_activity_log()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_actor uuid := auth.uid();
  v_summary text;
  v_entity_id text;
  v_cluster_name text;
BEGIN
  IF TG_TABLE_NAME = 'emds' THEN
    IF TG_OP = 'INSERT' THEN
      v_entity_id := NEW.id::text;
      v_summary := format('Added EMD %s (%s Â· %s %s)', NEW.emd_number, NEW.list, NEW.currency, NEW.amount);
    ELSIF TG_OP = 'UPDATE' THEN
      v_entity_id := NEW.id::text;
      IF OLD.status IS DISTINCT FROM NEW.status THEN
        v_summary := format('EMD %s status changed: %s â†’ %s', NEW.emd_number, OLD.status, NEW.status);
      ELSE
        v_summary := format('Updated EMD %s (%s)', NEW.emd_number, NEW.status);
      END IF;
    ELSIF TG_OP = 'DELETE' THEN
      v_entity_id := OLD.id::text;
      v_summary := format('Deleted EMD %s (%s)', OLD.emd_number, OLD.list);
    END IF;
  ELSIF TG_TABLE_NAME = 'agents' THEN
    IF TG_OP = 'INSERT' THEN
      v_entity_id := NEW.id::text;
      v_summary := format('Added %s agent %s (%s)', NEW.list, NEW.name, NEW.code);
    ELSIF TG_OP = 'UPDATE' THEN
      v_entity_id := NEW.id::text;
      IF OLD.final_status IS DISTINCT FROM NEW.final_status THEN
        v_summary := format('Agent %s status changed: %s â†’ %s', NEW.name, OLD.final_status, NEW.final_status);
      ELSE
        RETURN COALESCE(NEW, OLD);
      END IF;
    ELSIF TG_OP = 'DELETE' THEN
      v_entity_id := OLD.id::text;
      v_summary := format('Deleted %s agent %s (%s)', OLD.list, OLD.name, OLD.code);
    END IF;
  ELSIF TG_TABLE_NAME = 'clusters' THEN
    IF TG_OP = 'INSERT' THEN
      v_entity_id := NEW.id::text;
      v_summary := format('Created %s cluster %s (limit %s)', NEW.pool, NEW.name, NEW.size_limit);
    ELSIF TG_OP = 'UPDATE' THEN
      v_entity_id := NEW.id::text;
      v_summary := format('Updated cluster %s (%s Â· limit %s)', NEW.name, NEW.pool, NEW.size_limit);
    ELSIF TG_OP = 'DELETE' THEN
      v_entity_id := OLD.id::text;
      v_summary := format('Deleted %s cluster %s', OLD.pool, OLD.name);
    END IF;
  ELSIF TG_TABLE_NAME = 'post_deliveries' THEN
    IF TG_OP = 'INSERT' OR TG_OP = 'UPDATE' THEN
      IF NEW.status = 'Sent' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'Sent') THEN
        v_entity_id := NEW.id::text;
        SELECT name INTO v_cluster_name FROM public.clusters WHERE id = NEW.cluster_id;
        v_summary := format('Marked daily %s post SENT for %s', NEW.pool, COALESCE(v_cluster_name, NEW.cluster_id::text));
      ELSE
        RETURN NEW;
      END IF;
    ELSIF TG_OP = 'DELETE' THEN
      v_entity_id := OLD.id::text;
      v_summary := format('Removed delivery record for cluster %s', OLD.cluster_id::text);
    END IF;
  ELSIF TG_TABLE_NAME = 'daily_updates' THEN
    IF TG_OP = 'INSERT' THEN
      v_entity_id := NEW.id::text;
      v_summary := format('Submitted Today''s EMD Update for %s (%s checked, %s changed)', NEW.list, NEW.emds_checked, NEW.emds_changed);
    ELSE
      RETURN COALESCE(NEW, OLD);
    END IF;
  END IF;

  INSERT INTO public.activity_log (user_id, action, entity_type, entity_id, summary)
  VALUES (v_actor, TG_OP, TG_TABLE_NAME, v_entity_id, COALESCE(v_summary, TG_OP || ' ' || TG_TABLE_NAME));

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_activity_emds ON public.emds;
CREATE TRIGGER trg_activity_emds
  AFTER INSERT OR UPDATE OR DELETE ON public.emds
  FOR EACH ROW EXECUTE FUNCTION public.trg_write_activity_log();

DROP TRIGGER IF EXISTS trg_activity_agents ON public.agents;
CREATE TRIGGER trg_activity_agents
  AFTER INSERT OR UPDATE OR DELETE ON public.agents
  FOR EACH ROW EXECUTE FUNCTION public.trg_write_activity_log();

DROP TRIGGER IF EXISTS trg_activity_clusters ON public.clusters;
CREATE TRIGGER trg_activity_clusters
  AFTER INSERT OR UPDATE OR DELETE ON public.clusters
  FOR EACH ROW EXECUTE FUNCTION public.trg_write_activity_log();

DROP TRIGGER IF EXISTS trg_activity_post_deliveries ON public.post_deliveries;
CREATE TRIGGER trg_activity_post_deliveries
  AFTER INSERT OR UPDATE OR DELETE ON public.post_deliveries
  FOR EACH ROW EXECUTE FUNCTION public.trg_write_activity_log();

DROP TRIGGER IF EXISTS trg_activity_daily_updates ON public.daily_updates;
CREATE TRIGGER trg_activity_daily_updates
  AFTER INSERT ON public.daily_updates
  FOR EACH ROW EXECUTE FUNCTION public.trg_write_activity_log();

-- 6. RPC: Find smallest cluster below size_limit in a pool (returns 0 rows if all clusters are full)
CREATE OR REPLACE FUNCTION public.find_cluster_with_free_space(target_pool text)
RETURNS TABLE (
  cluster_id uuid,
  cluster_name text,
  email_count int,
  size_limit int,
  free_slots int
)
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  SELECT
    c.id AS cluster_id,
    c.name AS cluster_name,
    count(ac.id) FILTER (WHERE ac.final_status = 'Active' AND coalesce(trim(ac.email), '') <> '')::int AS email_count,
    c.size_limit,
    GREATEST(0, c.size_limit - count(ac.id) FILTER (WHERE ac.final_status = 'Active' AND coalesce(trim(ac.email), '') <> '')::int)::int AS free_slots
  FROM public.clusters c
  LEFT JOIN public.agent_contacts ac ON ac.cluster_id = c.id
  WHERE c.pool = target_pool
  GROUP BY c.id, c.name, c.size_limit
  HAVING count(ac.id) FILTER (WHERE ac.final_status = 'Active' AND coalesce(trim(ac.email), '') <> '') < c.size_limit
  ORDER BY email_count ASC, c.name ASC
  LIMIT 1;
$$;

-- 7. Daily Snapshot Function (invoked via pg_cron or admin "Take snapshot now" button)
CREATE OR REPLACE FUNCTION public.take_daily_snapshot(target_date date DEFAULT current_date)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_role text;
  v_list text;
  v_pool text;
  v_active_agents int;
  v_clusters int;
  v_active_emds int;
  v_expiring_7d int;
  v_expired int;
  v_used int;
  v_refunded int;
  v_cancelled int;
  v_posts_sent int;
  v_posts_pending int;
BEGIN
  IF auth.uid() IS NOT NULL THEN
    SELECT role INTO v_role FROM public.profiles WHERE id = auth.uid();
    IF v_role <> 'admin' THEN
      RAISE EXCEPTION 'Only admin users can trigger a manual snapshot';
    END IF;
  END IF;

  FOREACH v_list IN ARRAY ARRAY['IATA', 'NON_IATA', 'CARGO'] LOOP
    v_pool := CASE WHEN v_list = 'CARGO' THEN 'CARGO' ELSE 'PASSENGER' END;

    SELECT count(*) INTO v_active_agents
      FROM public.agents WHERE list = v_list AND final_status = 'Active';

    SELECT count(DISTINCT ac.cluster_id) INTO v_clusters
      FROM public.agent_contacts ac
      WHERE ac.list = v_list AND ac.cluster_id IS NOT NULL AND ac.final_status = 'Active';

    SELECT
      count(*) FILTER (WHERE status = 'Active'),
      count(*) FILTER (WHERE status = 'Active' AND valid_until >= target_date AND valid_until <= target_date + 7),
      count(*) FILTER (WHERE status = 'Expired' OR (status = 'Active' AND valid_until < target_date)),
      count(*) FILTER (WHERE status = 'Used'),
      count(*) FILTER (WHERE status = 'Refunded'),
      count(*) FILTER (WHERE status = 'Cancelled')
    INTO v_active_emds, v_expiring_7d, v_expired, v_used, v_refunded, v_cancelled
    FROM public.emds
    WHERE list = v_list;

    SELECT count(DISTINCT pd.cluster_id) INTO v_posts_sent
    FROM public.post_deliveries pd
    JOIN public.post_batches pb ON pb.id = pd.batch_id
    WHERE pb.post_date = target_date AND pd.pool = v_pool AND pd.status = 'Sent';

    SELECT GREATEST(0, count(*) - v_posts_sent) INTO v_posts_pending
    FROM public.clusters
    WHERE pool = v_pool;

    INSERT INTO public.daily_snapshots (
      snapshot_date, list, active_agents, clusters, active_emds, expiring_7d,
      expired, used, refunded, cancelled, posts_sent, posts_pending
    )
    VALUES (
      target_date, v_list, v_active_agents, v_clusters, v_active_emds, v_expiring_7d,
      v_expired, v_used, v_refunded, v_cancelled, v_posts_sent, v_posts_pending
    )
    ON CONFLICT (snapshot_date, list) DO UPDATE SET
      active_agents = EXCLUDED.active_agents,
      clusters = EXCLUDED.clusters,
      active_emds = EXCLUDED.active_emds,
      expiring_7d = EXCLUDED.expiring_7d,
      expired = EXCLUDED.expired,
      used = EXCLUDED.used,
      refunded = EXCLUDED.refunded,
      cancelled = EXCLUDED.cancelled,
      posts_sent = EXCLUDED.posts_sent,
      posts_pending = EXCLUDED.posts_pending;
  END LOOP;
END;
$$;

-- 8. Enable Supabase Realtime on live tables
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.emds; EXCEPTION WHEN duplicate_object THEN NULL; END;
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.post_deliveries; EXCEPTION WHEN duplicate_object THEN NULL; END;
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.activity_log; EXCEPTION WHEN duplicate_object THEN NULL; END;
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.daily_updates; EXCEPTION WHEN duplicate_object THEN NULL; END;
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.cluster_change_history; EXCEPTION WHEN duplicate_object THEN NULL; END;
  END IF;
END $$;


-- >>> FILE: 0003_views.sql <<<
-- ============================================================================
-- AeroDesk CRM â€” Migration 0003: Dashboard & Reporting SQL Views
-- Pool-based Recipient Cluster Model (PASSENGER = IATA + Non-IATA, CARGO = Cargo)
-- All views use security_invoker = true so Postgres RLS applies strictly!
-- ============================================================================

-- 1. Per-list KPI summary (IATA, NON_IATA, CARGO)
CREATE OR REPLACE VIEW public.v_dashboard_list_summary
WITH (security_invoker = true) AS
WITH lists AS (
  SELECT unnest(ARRAY['IATA', 'NON_IATA', 'CARGO']) AS list
),
agent_agg AS (
  SELECT
    list,
    count(*) FILTER (WHERE final_status = 'Active') AS active_agents,
    count(*) FILTER (WHERE final_status = 'Doubtful') AS doubtful_agents,
    count(*) FILTER (WHERE final_status IN ('Dead', 'No Email')) AS archived_agents
  FROM public.agents
  GROUP BY list
),
contact_agg AS (
  SELECT
    ac.list,
    count(*) FILTER (WHERE ac.final_status = 'Active' AND coalesce(trim(ac.email), '') <> '') AS active_contacts,
    count(*) FILTER (WHERE ac.final_status = 'Active' AND coalesce(trim(ac.email), '') <> '' AND ac.cluster_id IS NULL) AS unassigned_active,
    count(DISTINCT ac.cluster_id) FILTER (WHERE ac.final_status = 'Active' AND ac.cluster_id IS NOT NULL) AS participating_clusters
  FROM public.agent_contacts ac
  GROUP BY ac.list
),
emd_agg AS (
  SELECT
    list,
    count(*) FILTER (WHERE status = 'Active') AS active_emds,
    count(*) FILTER (WHERE status = 'Active' AND valid_until >= current_date AND valid_until <= current_date + 7) AS expiring_7d,
    count(*) FILTER (WHERE status = 'Expired' OR (status = 'Active' AND valid_until < current_date)) AS expired_emds,
    count(*) FILTER (WHERE status = 'Active' AND valid_until < current_date) AS expired_still_active,
    count(*) FILTER (WHERE status = 'Used') AS used_emds,
    count(*) FILTER (WHERE status = 'Refunded') AS refunded_emds,
    count(*) FILTER (WHERE status = 'Cancelled') AS cancelled_emds
  FROM public.emds
  GROUP BY list
)
SELECT
  l.list,
  coalesce(ag.active_agents, 0)::int AS active_agents,
  coalesce(ct.active_contacts, 0)::int AS active_contacts,
  coalesce(ag.doubtful_agents, 0)::int AS doubtful_agents,
  coalesce(ag.archived_agents, 0)::int AS archived_agents,
  coalesce(ct.unassigned_active, 0)::int AS unassigned_active,
  coalesce(ct.participating_clusters, 0)::int AS total_clusters,
  coalesce(em.active_emds, 0)::int AS active_emds,
  coalesce(em.expiring_7d, 0)::int AS expiring_7d,
  coalesce(em.expired_emds, 0)::int AS expired_emds,
  coalesce(em.expired_still_active, 0)::int AS expired_still_active,
  coalesce(em.used_emds, 0)::int AS used_emds,
  coalesce(em.refunded_emds, 0)::int AS refunded_emds,
  coalesce(em.cancelled_emds, 0)::int AS cancelled_emds
FROM lists l
LEFT JOIN agent_agg ag ON ag.list = l.list
LEFT JOIN contact_agg ct ON ct.list = l.list
LEFT JOIN emd_agg em ON em.list = l.list;

-- 2. Cluster stats + Today's post status per cluster (email-recipient unit!)
CREATE OR REPLACE VIEW public.v_cluster_stats
WITH (security_invoker = true) AS
WITH recipient_counts AS (
  SELECT
    ac.cluster_id,
    count(ac.id) FILTER (WHERE ac.final_status = 'Active' AND coalesce(trim(ac.email), '') <> '') AS email_count,
    count(ac.id) FILTER (WHERE ac.final_status = 'Active' AND coalesce(trim(ac.email), '') <> '' AND ac.list = 'IATA') AS iata_count,
    count(ac.id) FILTER (WHERE ac.final_status = 'Active' AND coalesce(trim(ac.email), '') <> '' AND ac.list = 'NON_IATA') AS non_iata_count,
    count(ac.id) FILTER (WHERE ac.final_status = 'Active' AND coalesce(trim(ac.email), '') <> '' AND ac.list = 'CARGO') AS cargo_count,
    count(DISTINCT ac.agent_id) FILTER (WHERE ac.final_status = 'Active') AS agent_count
  FROM public.agent_contacts ac
  WHERE ac.cluster_id IS NOT NULL
  GROUP BY ac.cluster_id
),
emd_counts AS (
  SELECT
    cluster_id,
    count(*) FILTER (WHERE status = 'Active') AS active_emds,
    count(*) FILTER (WHERE status = 'Active' AND valid_until >= current_date AND valid_until <= current_date + 7) AS expiring_emds
  FROM public.emds
  WHERE cluster_id IS NOT NULL
  GROUP BY cluster_id
),
today_sent AS (
  SELECT DISTINCT ON (pd.cluster_id)
    pd.cluster_id,
    pd.status,
    pd.sent_at,
    pd.sent_by,
    p.full_name AS sent_by_name,
    pb.channel
  FROM public.post_deliveries pd
  JOIN public.post_batches pb ON pb.id = pd.batch_id
  LEFT JOIN public.profiles p ON p.id = pd.sent_by
  WHERE pb.post_date = current_date AND pd.status = 'Sent'
  ORDER BY pd.cluster_id, pd.sent_at DESC NULLS LAST
)
SELECT
  c.id,
  c.pool,
  c.name,
  c.city,
  c.size_limit,
  c.whatsapp_ref,
  c.owner_id,
  owner_p.full_name AS owner_name,
  c.created_at,
  c.pool AS channel,
  coalesce(rc.email_count, 0)::int AS email_count,
  coalesce(rc.iata_count, 0)::int AS iata_count,
  coalesce(rc.non_iata_count, 0)::int AS non_iata_count,
  coalesce(rc.cargo_count, 0)::int AS cargo_count,
  coalesce(rc.agent_count, 0)::int AS agent_count,
  coalesce(rc.email_count, 0)::int AS active_recipients,
  GREATEST(0, c.size_limit - coalesce(rc.email_count, 0))::int AS free_slots,
  (coalesce(rc.email_count, 0) >= c.size_limit) AS is_full,
  coalesce(ec.active_emds, 0)::int AS active_emds,
  coalesce(ec.expiring_emds, 0)::int AS expiring_emds,
  coalesce(ts.status, 'Pending') AS today_status,
  ts.sent_at AS today_sent_at,
  ts.sent_by_name AS today_sent_by
FROM public.clusters c
LEFT JOIN public.profiles owner_p ON owner_p.id = c.owner_id
LEFT JOIN recipient_counts rc ON rc.cluster_id = c.id
LEFT JOIN emd_counts ec ON ec.cluster_id = c.id
LEFT JOIN today_sent ts ON ts.cluster_id = c.id;

-- 3. Per-Pool Dashboard Summary (PASSENGER = IATA + Non-IATA combined; CARGO = Cargo only)
CREATE OR REPLACE VIEW public.v_dashboard_pool_summary
WITH (security_invoker = true) AS
WITH pools AS (
  SELECT unnest(ARRAY['PASSENGER', 'CARGO']) AS pool
),
email_agg AS (
  SELECT
    pool,
    count(*) FILTER (WHERE final_status = 'Active' AND coalesce(trim(email), '') <> '') AS total_emails,
    count(*) FILTER (WHERE final_status = 'Active' AND coalesce(trim(email), '') <> '' AND list = 'IATA') AS iata_emails,
    count(*) FILTER (WHERE final_status = 'Active' AND coalesce(trim(email), '') <> '' AND list = 'NON_IATA') AS non_iata_emails,
    count(*) FILTER (WHERE final_status = 'Active' AND coalesce(trim(email), '') <> '' AND list = 'CARGO') AS cargo_emails,
    count(*) FILTER (WHERE final_status = 'Active' AND coalesce(trim(email), '') <> '' AND cluster_id IS NULL) AS unassigned_emails
  FROM public.agent_contacts
  GROUP BY pool
),
cluster_agg AS (
  SELECT
    pool,
    count(*)::int AS total_clusters,
    count(*) FILTER (WHERE today_status = 'Sent')::int AS sent_today,
    count(*) FILTER (WHERE today_status <> 'Sent')::int AS pending_today,
    count(*) FILTER (WHERE is_full)::int AS full_clusters
  FROM public.v_cluster_stats
  GROUP BY pool
)
SELECT
  p.pool,
  coalesce(ea.total_emails, 0)::int AS total_emails,
  coalesce(ea.iata_emails, 0)::int AS iata_emails,
  coalesce(ea.non_iata_emails, 0)::int AS non_iata_emails,
  coalesce(ea.cargo_emails, 0)::int AS cargo_emails,
  coalesce(ea.unassigned_emails, 0)::int AS unassigned_emails,
  coalesce(ca.total_clusters, 0)::int AS total_clusters,
  coalesce(ca.sent_today, 0)::int AS sent_today,
  coalesce(ca.pending_today, 0)::int AS pending_today,
  coalesce(ca.full_clusters, 0)::int AS full_clusters
FROM pools p
LEFT JOIN email_agg ea ON ea.pool = p.pool
LEFT JOIN cluster_agg ca ON ca.pool = p.pool;

-- 4. EMD Status Split per list
CREATE OR REPLACE VIEW public.v_emd_status_split
WITH (security_invoker = true) AS
SELECT
  list,
  status,
  count(*)::int AS count
FROM public.emds
GROUP BY list, status;

-- 5. Agents by City (top cities breakdown per list)
CREATE OR REPLACE VIEW public.v_agents_by_city
WITH (security_invoker = true) AS
SELECT
  a.list,
  a.city,
  count(DISTINCT a.id)::int AS active_agents,
  count(ac.id) FILTER (WHERE ac.final_status = 'Active' AND coalesce(trim(ac.email), '') <> '')::int AS active_recipients
FROM public.agents a
LEFT JOIN public.agent_contacts ac ON ac.agent_id = a.id
WHERE a.final_status = 'Active'
GROUP BY a.list, a.city;

-- 6. Today's Daily Staff Updates (latest submission per list for today)
CREATE OR REPLACE VIEW public.v_today_daily_updates
WITH (security_invoker = true) AS
SELECT DISTINCT ON (du.list)
  du.id,
  du.update_date,
  du.list,
  du.updated_by,
  p.full_name AS updated_by_name,
  du.emds_checked,
  du.emds_changed,
  du.note,
  du.created_at
FROM public.daily_updates du
LEFT JOIN public.profiles p ON p.id = du.updated_by
WHERE du.update_date = current_date
ORDER BY du.list, du.created_at DESC;

-- 7. Changes Today (added EMDs, status transitions today, expiring today)
CREATE OR REPLACE VIEW public.v_changes_today
WITH (security_invoker = true) AS
SELECT
  'ADDED'::text AS change_type,
  e.list,
  'New EMD'::text AS transition_label,
  count(*)::int AS count
FROM public.emds e
WHERE e.created_at::date = current_date
GROUP BY e.list
UNION ALL
SELECT
  'STATUS_CHANGE'::text AS change_type,
  e.list,
  (coalesce(h.old_status, 'New') || ' â†’ ' || h.new_status) AS transition_label,
  count(*)::int AS count
FROM public.emd_status_history h
JOIN public.emds e ON e.id = h.emd_id
WHERE h.changed_at::date = current_date AND h.old_status IS NOT NULL
GROUP BY e.list, h.old_status, h.new_status
UNION ALL
SELECT
  'EXPIRING_TODAY'::text AS change_type,
  e.list,
  'Expiring Today'::text AS transition_label,
  count(*)::int AS count
FROM public.emds e
WHERE e.status = 'Active' AND e.valid_until = current_date
GROUP BY e.list;

-- 8. Cross-List Duplicate Emails Alert View (e.g. Cargo overlapping with Passenger)
CREATE OR REPLACE VIEW public.v_cross_list_duplicate_emails
WITH (security_invoker = true) AS
SELECT
  lower(trim(ac.email)) AS email,
  array_agg(DISTINCT ac.list ORDER BY ac.list) AS lists,
  array_agg(DISTINCT ac.agent_id) AS agent_ids,
  count(DISTINCT ac.list)::int AS list_count
FROM public.agent_contacts ac
WHERE ac.final_status IN ('Active', 'Doubtful')
  AND coalesce(trim(ac.email), '') <> ''
GROUP BY lower(trim(ac.email))
HAVING count(DISTINCT ac.list) > 1;


-- >>> FILE: 0004_rls_policies.sql <<<
-- ============================================================================
-- AeroDesk CRM â€” Migration 0004: Strict Row Level Security (RLS) Policies
-- Roles:
--   admin : SELECT, INSERT, UPDATE, DELETE on all tables + user management
--   staff : SELECT, INSERT, UPDATE on operational tables; NO DELETE; NO user mgmt
--   boss  : SELECT (read-only) on all tables; NO INSERT/UPDATE/DELETE
--   anon  : ZERO access (no policies granted)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role FROM public.profiles WHERE id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION public.has_profile()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.profiles WHERE id = auth.uid());
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.current_user_role() = 'admin';
$$;

CREATE OR REPLACE FUNCTION public.is_staff_or_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.current_user_role() IN ('admin', 'staff');
$$;

-- Revoke anon direct access explicitly for defense in depth
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon;

-- Enable RLS on EVERY table
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.clusters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cluster_change_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.emds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.emd_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.post_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.post_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_updates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.daily_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activity_log ENABLE ROW LEVEL SECURITY;

-- 1. profiles
DROP POLICY IF EXISTS profiles_select ON public.profiles;
CREATE POLICY profiles_select ON public.profiles
  FOR SELECT TO authenticated USING (public.has_profile());
DROP POLICY IF EXISTS profiles_insert_admin ON public.profiles;
CREATE POLICY profiles_insert_admin ON public.profiles
  FOR INSERT TO authenticated WITH CHECK (public.is_admin());
DROP POLICY IF EXISTS profiles_update_admin ON public.profiles;
CREATE POLICY profiles_update_admin ON public.profiles
  FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());
DROP POLICY IF EXISTS profiles_delete_admin ON public.profiles;
CREATE POLICY profiles_delete_admin ON public.profiles
  FOR DELETE TO authenticated USING (public.is_admin());

-- 2. app_settings
DROP POLICY IF EXISTS settings_select ON public.app_settings;
CREATE POLICY settings_select ON public.app_settings
  FOR SELECT TO authenticated USING (public.has_profile());
DROP POLICY IF EXISTS settings_update_admin ON public.app_settings;
CREATE POLICY settings_update_admin ON public.app_settings
  FOR UPDATE TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());
DROP POLICY IF EXISTS settings_insert_admin ON public.app_settings;
CREATE POLICY settings_insert_admin ON public.app_settings
  FOR INSERT TO authenticated WITH CHECK (public.is_admin());

-- 3. clusters
DROP POLICY IF EXISTS clusters_select ON public.clusters;
CREATE POLICY clusters_select ON public.clusters FOR SELECT TO authenticated USING (public.has_profile());
DROP POLICY IF EXISTS clusters_insert ON public.clusters;
CREATE POLICY clusters_insert ON public.clusters FOR INSERT TO authenticated WITH CHECK (public.is_staff_or_admin());
DROP POLICY IF EXISTS clusters_update ON public.clusters;
CREATE POLICY clusters_update ON public.clusters FOR UPDATE TO authenticated USING (public.is_staff_or_admin()) WITH CHECK (public.is_staff_or_admin());
DROP POLICY IF EXISTS clusters_delete ON public.clusters;
CREATE POLICY clusters_delete ON public.clusters FOR DELETE TO authenticated USING (public.is_admin());

-- 4. agents
DROP POLICY IF EXISTS agents_select ON public.agents;
CREATE POLICY agents_select ON public.agents FOR SELECT TO authenticated USING (public.has_profile());
DROP POLICY IF EXISTS agents_insert ON public.agents;
CREATE POLICY agents_insert ON public.agents FOR INSERT TO authenticated WITH CHECK (public.is_staff_or_admin());
DROP POLICY IF EXISTS agents_update ON public.agents;
CREATE POLICY agents_update ON public.agents FOR UPDATE TO authenticated USING (public.is_staff_or_admin()) WITH CHECK (public.is_staff_or_admin());
DROP POLICY IF EXISTS agents_delete ON public.agents;
CREATE POLICY agents_delete ON public.agents FOR DELETE TO authenticated USING (public.is_admin());

-- 5. agent_contacts
DROP POLICY IF EXISTS contacts_select ON public.agent_contacts;
CREATE POLICY contacts_select ON public.agent_contacts FOR SELECT TO authenticated USING (public.has_profile());
DROP POLICY IF EXISTS contacts_insert ON public.agent_contacts;
CREATE POLICY contacts_insert ON public.agent_contacts FOR INSERT TO authenticated WITH CHECK (public.is_staff_or_admin());
DROP POLICY IF EXISTS contacts_update ON public.agent_contacts;
CREATE POLICY contacts_update ON public.agent_contacts FOR UPDATE TO authenticated USING (public.is_staff_or_admin()) WITH CHECK (public.is_staff_or_admin());
DROP POLICY IF EXISTS contacts_delete ON public.agent_contacts;
CREATE POLICY contacts_delete ON public.agent_contacts FOR DELETE TO authenticated USING (public.is_admin());

-- 6. cluster_change_history
DROP POLICY IF EXISTS cluster_history_select ON public.cluster_change_history;
CREATE POLICY cluster_history_select ON public.cluster_change_history FOR SELECT TO authenticated USING (public.has_profile());
DROP POLICY IF EXISTS cluster_history_insert ON public.cluster_change_history;
CREATE POLICY cluster_history_insert ON public.cluster_change_history FOR INSERT TO authenticated WITH CHECK (public.is_staff_or_admin());
DROP POLICY IF EXISTS cluster_history_delete ON public.cluster_change_history;
CREATE POLICY cluster_history_delete ON public.cluster_change_history FOR DELETE TO authenticated USING (public.is_admin());

-- 7. emds
DROP POLICY IF EXISTS emds_select ON public.emds;
CREATE POLICY emds_select ON public.emds FOR SELECT TO authenticated USING (public.has_profile());
DROP POLICY IF EXISTS emds_insert ON public.emds;
CREATE POLICY emds_insert ON public.emds FOR INSERT TO authenticated WITH CHECK (public.is_staff_or_admin());
DROP POLICY IF EXISTS emds_update ON public.emds;
CREATE POLICY emds_update ON public.emds FOR UPDATE TO authenticated USING (public.is_staff_or_admin()) WITH CHECK (public.is_staff_or_admin());
DROP POLICY IF EXISTS emds_delete ON public.emds;
CREATE POLICY emds_delete ON public.emds FOR DELETE TO authenticated USING (public.is_admin());

-- 8. emd_status_history
DROP POLICY IF EXISTS emd_history_select ON public.emd_status_history;
CREATE POLICY emd_history_select ON public.emd_status_history FOR SELECT TO authenticated USING (public.has_profile());
DROP POLICY IF EXISTS emd_history_insert ON public.emd_status_history;
CREATE POLICY emd_history_insert ON public.emd_status_history FOR INSERT TO authenticated WITH CHECK (public.is_staff_or_admin());
DROP POLICY IF EXISTS emd_history_delete ON public.emd_status_history;
CREATE POLICY emd_history_delete ON public.emd_status_history FOR DELETE TO authenticated USING (public.is_admin());

-- 9. post_batches
DROP POLICY IF EXISTS post_batches_select ON public.post_batches;
CREATE POLICY post_batches_select ON public.post_batches FOR SELECT TO authenticated USING (public.has_profile());
DROP POLICY IF EXISTS post_batches_insert ON public.post_batches;
CREATE POLICY post_batches_insert ON public.post_batches FOR INSERT TO authenticated WITH CHECK (public.is_staff_or_admin());
DROP POLICY IF EXISTS post_batches_update ON public.post_batches;
CREATE POLICY post_batches_update ON public.post_batches FOR UPDATE TO authenticated USING (public.is_staff_or_admin()) WITH CHECK (public.is_staff_or_admin());
DROP POLICY IF EXISTS post_batches_delete ON public.post_batches;
CREATE POLICY post_batches_delete ON public.post_batches FOR DELETE TO authenticated USING (public.is_admin());

-- 10. post_deliveries
DROP POLICY IF EXISTS post_deliveries_select ON public.post_deliveries;
CREATE POLICY post_deliveries_select ON public.post_deliveries FOR SELECT TO authenticated USING (public.has_profile());
DROP POLICY IF EXISTS post_deliveries_insert ON public.post_deliveries;
CREATE POLICY post_deliveries_insert ON public.post_deliveries FOR INSERT TO authenticated WITH CHECK (public.is_staff_or_admin());
DROP POLICY IF EXISTS post_deliveries_update ON public.post_deliveries;
CREATE POLICY post_deliveries_update ON public.post_deliveries FOR UPDATE TO authenticated USING (public.is_staff_or_admin()) WITH CHECK (public.is_staff_or_admin());
DROP POLICY IF EXISTS post_deliveries_delete ON public.post_deliveries;
CREATE POLICY post_deliveries_delete ON public.post_deliveries FOR DELETE TO authenticated USING (public.is_admin());

-- 11. daily_updates
DROP POLICY IF EXISTS daily_updates_select ON public.daily_updates;
CREATE POLICY daily_updates_select ON public.daily_updates FOR SELECT TO authenticated USING (public.has_profile());
DROP POLICY IF EXISTS daily_updates_insert ON public.daily_updates;
CREATE POLICY daily_updates_insert ON public.daily_updates FOR INSERT TO authenticated WITH CHECK (public.is_staff_or_admin());
DROP POLICY IF EXISTS daily_updates_update ON public.daily_updates;
CREATE POLICY daily_updates_update ON public.daily_updates FOR UPDATE TO authenticated USING (public.is_staff_or_admin()) WITH CHECK (public.is_staff_or_admin());
DROP POLICY IF EXISTS daily_updates_delete ON public.daily_updates;
CREATE POLICY daily_updates_delete ON public.daily_updates FOR DELETE TO authenticated USING (public.is_admin());

-- 12. daily_snapshots
DROP POLICY IF EXISTS snapshots_select ON public.daily_snapshots;
CREATE POLICY snapshots_select ON public.daily_snapshots FOR SELECT TO authenticated USING (public.has_profile());
DROP POLICY IF EXISTS snapshots_admin_all ON public.daily_snapshots;
CREATE POLICY snapshots_admin_all ON public.daily_snapshots FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());

-- 13. activity_log
DROP POLICY IF EXISTS activity_select ON public.activity_log;
CREATE POLICY activity_select ON public.activity_log FOR SELECT TO authenticated USING (public.has_profile());
DROP POLICY IF EXISTS activity_delete ON public.activity_log;
CREATE POLICY activity_delete ON public.activity_log FOR DELETE TO authenticated USING (public.is_admin());


-- >>> FILE: 0005_command_center_and_post_studio.sql <<<
-- ============================================================================
-- AeroDesk CRM â€” Migration 0005: Boss Command Center + Post Studio
-- Adds:
--   1) post_batches.caption
--   2) post_deliveries.delivery_method, recipients_count, excluded_dead, excluded_doubtful
--      + 'Sending' live status for pulsing amber Cluster Wall tiles
--   3) post_assets table (flyer images stored in private Storage bucket 'post-assets')
--   4) Private Supabase Storage bucket 'post-assets' + strict RLS policies
--   5) View public.cluster_overview (1-query power for the 22-tile Cluster Wall & EMDs-by-cluster)
-- ============================================================================

-- 1. Enhance post_batches with caption column (syncing with body)
ALTER TABLE public.post_batches
  ADD COLUMN IF NOT EXISTS caption text NOT NULL DEFAULT '';

UPDATE public.post_batches
SET caption = body
WHERE caption = '' AND coalesce(body, '') <> '';

-- 2. Enhance post_deliveries with delivery_method, counts, and 'Sending' status
ALTER TABLE public.post_deliveries
  ADD COLUMN IF NOT EXISTS delivery_method text NOT NULL DEFAULT 'MANUAL',
  ADD COLUMN IF NOT EXISTS recipients_count int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS excluded_dead int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS excluded_doubtful int NOT NULL DEFAULT 0;

DO $$
BEGIN
  ALTER TABLE public.post_deliveries DROP CONSTRAINT IF EXISTS post_deliveries_status_check;
  ALTER TABLE public.post_deliveries
    ADD CONSTRAINT post_deliveries_status_check CHECK (status IN ('Pending', 'Sending', 'Sent'));

  ALTER TABLE public.post_deliveries DROP CONSTRAINT IF EXISTS post_deliveries_delivery_method_check;
  ALTER TABLE public.post_deliveries
    ADD CONSTRAINT post_deliveries_delivery_method_check CHECK (delivery_method IN ('EMAIL', 'WHATSAPP', 'MANUAL'));
END $$;

-- 3. Post Assets table (flyer images linked to post_batches)
CREATE TABLE IF NOT EXISTS public.post_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id uuid NOT NULL REFERENCES public.post_batches(id) ON DELETE CASCADE,
  storage_path text NOT NULL,
  file_name text NOT NULL,
  mime_type text NOT NULL DEFAULT 'image/jpeg',
  size_bytes int NOT NULL DEFAULT 0,
  sort_order int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_post_assets_batch_sort
  ON public.post_assets (batch_id, sort_order ASC);

-- 4. RLS on post_assets (read: all logged-in profiles; insert/update: admin/staff; delete: admin)
REVOKE ALL ON public.post_assets FROM anon;
ALTER TABLE public.post_assets ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS post_assets_select ON public.post_assets;
CREATE POLICY post_assets_select ON public.post_assets
  FOR SELECT TO authenticated USING (public.has_profile());

DROP POLICY IF EXISTS post_assets_insert ON public.post_assets;
CREATE POLICY post_assets_insert ON public.post_assets
  FOR INSERT TO authenticated WITH CHECK (public.is_staff_or_admin());

DROP POLICY IF EXISTS post_assets_update ON public.post_assets;
CREATE POLICY post_assets_update ON public.post_assets
  FOR UPDATE TO authenticated USING (public.is_staff_or_admin()) WITH CHECK (public.is_staff_or_admin());

DROP POLICY IF EXISTS post_assets_delete ON public.post_assets;
CREATE POLICY post_assets_delete ON public.post_assets
  FOR DELETE TO authenticated USING (public.is_admin());

-- 5. Private Supabase Storage bucket 'post-assets' + RLS Policies
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'post-assets',
  'post-assets',
  false,
  10485760,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = 10485760,
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp'];

DROP POLICY IF EXISTS post_assets_storage_select ON storage.objects;
CREATE POLICY post_assets_storage_select ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'post-assets' AND public.has_profile());

DROP POLICY IF EXISTS post_assets_storage_insert ON storage.objects;
CREATE POLICY post_assets_storage_insert ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'post-assets' AND public.is_staff_or_admin());

DROP POLICY IF EXISTS post_assets_storage_update ON storage.objects;
CREATE POLICY post_assets_storage_update ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'post-assets' AND public.is_staff_or_admin())
  WITH CHECK (bucket_id = 'post-assets' AND public.is_staff_or_admin());

DROP POLICY IF EXISTS post_assets_storage_delete ON storage.objects;
CREATE POLICY post_assets_storage_delete ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'post-assets' AND public.is_staff_or_admin());

-- 6. Unified View: public.cluster_overview (powers the 22-tile Cluster Wall & EMDs-by-cluster in 1 query!)
CREATE OR REPLACE VIEW public.cluster_overview
WITH (security_invoker = true) AS
WITH contact_agg AS (
  SELECT
    ac.cluster_id,
    count(ac.id) FILTER (WHERE ac.final_status = 'Active' AND coalesce(trim(ac.email), '') <> '') AS emails,
    count(ac.id) FILTER (WHERE ac.final_status = 'Active' AND coalesce(trim(ac.email), '') <> '' AND ac.list = 'IATA') AS iata_count,
    count(ac.id) FILTER (WHERE ac.final_status = 'Active' AND coalesce(trim(ac.email), '') <> '' AND ac.list = 'NON_IATA') AS non_iata_count,
    count(ac.id) FILTER (WHERE ac.final_status = 'Active' AND coalesce(trim(ac.email), '') <> '' AND ac.list = 'CARGO') AS cargo_count,
    count(ac.id) FILTER (WHERE ac.final_status = 'Doubtful' AND coalesce(trim(ac.email), '') <> '') AS doubtful_count,
    count(ac.id) FILTER (WHERE ac.final_status IN ('Dead', 'No Email') OR coalesce(trim(ac.email), '') = '') AS dead_count,
    count(DISTINCT ac.agent_id) FILTER (WHERE ac.final_status = 'Active') AS agent_count
  FROM public.agent_contacts ac
  WHERE ac.cluster_id IS NOT NULL
  GROUP BY ac.cluster_id
),
emd_agg AS (
  SELECT
    cluster_id,
    count(*) FILTER (WHERE status = 'Active') AS active_emds,
    count(*) FILTER (WHERE status = 'Active' AND valid_until >= current_date AND valid_until <= current_date + 7) AS expiring_emds,
    count(*) FILTER (WHERE status = 'Expired' OR (status = 'Active' AND valid_until < current_date)) AS expired_emds,
    count(*) FILTER (WHERE status = 'Used') AS used_emds,
    count(*) FILTER (WHERE status = 'Refunded') AS refunded_emds,
    count(*) FILTER (WHERE status = 'Cancelled') AS cancelled_emds
  FROM public.emds
  WHERE cluster_id IS NOT NULL
  GROUP BY cluster_id
),
today_del AS (
  SELECT DISTINCT ON (pd.cluster_id)
    pd.cluster_id,
    pd.status,
    pd.sent_at,
    pd.sent_by,
    pd.delivery_method,
    p.full_name AS sent_by_name
  FROM public.post_deliveries pd
  JOIN public.post_batches pb ON pb.id = pd.batch_id
  LEFT JOIN public.profiles p ON p.id = pd.sent_by
  WHERE pb.post_date = current_date
  ORDER BY
    pd.cluster_id,
    CASE pd.status WHEN 'Sent' THEN 1 WHEN 'Sending' THEN 2 ELSE 3 END,
    pd.sent_at DESC NULLS LAST
)
SELECT
  c.id AS cluster_id,
  c.pool AS list,
  c.pool,
  c.name,
  c.city,
  c.size_limit,
  c.whatsapp_ref,
  c.owner_id,
  owner_p.full_name AS owner_name,
  c.created_at,
  coalesce(ca.emails, 0)::int AS emails,
  coalesce(ca.iata_count, 0)::int AS iata_count,
  coalesce(ca.non_iata_count, 0)::int AS non_iata_count,
  coalesce(ca.cargo_count, 0)::int AS cargo_count,
  coalesce(ca.doubtful_count, 0)::int AS doubtful_count,
  coalesce(ca.dead_count, 0)::int AS dead_count,
  coalesce(ca.agent_count, 0)::int AS agent_count,
  GREATEST(0, c.size_limit - coalesce(ca.emails, 0))::int AS free_slots,
  (coalesce(ca.emails, 0) >= c.size_limit) AS is_full,
  coalesce(ea.active_emds, 0)::int AS active_emds,
  coalesce(ea.expiring_emds, 0)::int AS expiring_emds,
  coalesce(ea.expired_emds, 0)::int AS expired_emds,
  coalesce(ea.used_emds, 0)::int AS used_emds,
  coalesce(ea.refunded_emds, 0)::int AS refunded_emds,
  coalesce(ea.cancelled_emds, 0)::int AS cancelled_emds,
  coalesce(td.status, 'Pending') AS today_status,
  td.sent_at,
  td.sent_by_name,
  td.delivery_method
FROM public.clusters c
LEFT JOIN public.profiles owner_p ON owner_p.id = c.owner_id
LEFT JOIN contact_agg ca ON ca.cluster_id = c.id
LEFT JOIN emd_agg ea ON ea.cluster_id = c.id
LEFT JOIN today_del td ON td.cluster_id = c.id;

-- 7. Add post_batches & post_assets to Realtime publication for live Post Preview updates
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.post_batches; EXCEPTION WHEN duplicate_object THEN NULL; END;
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.post_assets; EXCEPTION WHEN duplicate_object THEN NULL; END;
  END IF;
END $$;


-- >>> FILE: 0006_multi_post_day.sql <<<
-- ============================================================================
-- AeroDesk CRM â€” Migration 0006: Multi-Post Day Override
-- Supports 7-8+ separate posts/day (e.g. 6 Passenger x 18 + 2 Cargo x 4 = 116 deliveries/day)
-- Adds:
--   1) post_batches.sort_order, scheduled_time, is_cancelled, cancelled_at, cancelled_by
--   2) Unified view public.post_cluster_matrix (1-query Delivery Matrix)
--   3) Updated public.cluster_overview (tracks X of N applicable posts sent per cluster)
--   4) Boss Stats views: v_daily_delivery_stats_30d, v_staff_delivery_performance, v_deliveries_per_hour_today
-- ============================================================================

-- 1. Enhance post_batches for multi-post daily scheduling, ordering, and non-destructive cancellation
ALTER TABLE public.post_batches
  ADD COLUMN IF NOT EXISTS sort_order int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS scheduled_time text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS is_cancelled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancelled_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_post_batches_date_active_order
  ON public.post_batches (post_date DESC, is_cancelled, sort_order ASC, created_at ASC);

-- 2. Update public.cluster_overview so each cluster shows exact "X of N applicable posts sent"
--    and turns complete ('Sent') ONLY when EVERY non-cancelled applicable post today is Sent!
DROP VIEW IF EXISTS public.cluster_overview;
CREATE OR REPLACE VIEW public.cluster_overview
WITH (security_invoker = true) AS
WITH contact_agg AS (
  SELECT
    ac.cluster_id,
    count(ac.id) FILTER (WHERE ac.final_status = 'Active' AND coalesce(trim(ac.email), '') <> '') AS emails,
    count(ac.id) FILTER (WHERE ac.final_status = 'Active' AND coalesce(trim(ac.email), '') <> '' AND ac.list = 'IATA') AS iata_count,
    count(ac.id) FILTER (WHERE ac.final_status = 'Active' AND coalesce(trim(ac.email), '') <> '' AND ac.list = 'NON_IATA') AS non_iata_count,
    count(ac.id) FILTER (WHERE ac.final_status = 'Active' AND coalesce(trim(ac.email), '') <> '' AND ac.list = 'CARGO') AS cargo_count,
    count(ac.id) FILTER (WHERE ac.final_status = 'Doubtful' AND coalesce(trim(ac.email), '') <> '') AS doubtful_count,
    count(ac.id) FILTER (WHERE ac.final_status IN ('Dead', 'No Email') OR coalesce(trim(ac.email), '') = '') AS dead_count,
    count(DISTINCT ac.agent_id) FILTER (WHERE ac.final_status = 'Active') AS agent_count
  FROM public.agent_contacts ac
  WHERE ac.cluster_id IS NOT NULL
  GROUP BY ac.cluster_id
),
emd_agg AS (
  SELECT
    cluster_id,
    count(*) FILTER (WHERE status = 'Active') AS active_emds,
    count(*) FILTER (WHERE status = 'Active' AND valid_until >= current_date AND valid_until <= current_date + 7) AS expiring_emds,
    count(*) FILTER (WHERE status = 'Expired' OR (status = 'Active' AND valid_until < current_date)) AS expired_emds,
    count(*) FILTER (WHERE status = 'Used') AS used_emds,
    count(*) FILTER (WHERE status = 'Refunded') AS refunded_emds,
    count(*) FILTER (WHERE status = 'Cancelled') AS cancelled_emds
  FROM public.emds
  WHERE cluster_id IS NOT NULL
  GROUP BY cluster_id
),
today_active_posts AS (
  SELECT id, channel
  FROM public.post_batches
  WHERE post_date = current_date AND is_cancelled = false
),
pool_post_totals AS (
  SELECT channel AS pool, count(*)::int AS total_posts
  FROM today_active_posts
  GROUP BY channel
),
cluster_post_progress AS (
  SELECT
    pd.cluster_id,
    count(*) FILTER (WHERE pd.status = 'Sent')::int AS sent_posts,
    count(*) FILTER (WHERE pd.status = 'Sending')::int AS sending_posts,
    max(pd.sent_at) FILTER (WHERE pd.status = 'Sent') AS last_sent_at,
    (array_agg(p.full_name ORDER BY pd.sent_at DESC NULLS LAST) FILTER (WHERE pd.status = 'Sent'))[1] AS last_sent_by,
    (array_agg(pd.delivery_method ORDER BY pd.sent_at DESC NULLS LAST) FILTER (WHERE pd.status = 'Sent'))[1] AS last_method
  FROM public.post_deliveries pd
  JOIN today_active_posts tap ON tap.id = pd.batch_id
  LEFT JOIN public.profiles p ON p.id = pd.sent_by
  GROUP BY pd.cluster_id
)
SELECT
  c.id AS cluster_id,
  c.pool AS list,
  c.pool,
  c.name,
  c.city,
  c.size_limit,
  c.whatsapp_ref,
  c.owner_id,
  owner_p.full_name AS owner_name,
  c.created_at,
  coalesce(ca.emails, 0)::int AS emails,
  coalesce(ca.iata_count, 0)::int AS iata_count,
  coalesce(ca.non_iata_count, 0)::int AS non_iata_count,
  coalesce(ca.cargo_count, 0)::int AS cargo_count,
  coalesce(ca.doubtful_count, 0)::int AS doubtful_count,
  coalesce(ca.dead_count, 0)::int AS dead_count,
  coalesce(ca.agent_count, 0)::int AS agent_count,
  GREATEST(0, c.size_limit - coalesce(ca.emails, 0))::int AS free_slots,
  (coalesce(ca.emails, 0) >= c.size_limit) AS is_full,
  coalesce(ea.active_emds, 0)::int AS active_emds,
  coalesce(ea.expiring_emds, 0)::int AS expiring_emds,
  coalesce(ea.expired_emds, 0)::int AS expired_emds,
  coalesce(ea.used_emds, 0)::int AS used_emds,
  coalesce(ea.refunded_emds, 0)::int AS refunded_emds,
  coalesce(ea.cancelled_emds, 0)::int AS cancelled_emds,
  coalesce(ppt.total_posts, 0)::int AS posts_total_today,
  coalesce(cpp.sent_posts, 0)::int AS posts_sent_today,
  GREATEST(0, coalesce(ppt.total_posts, 0) - coalesce(cpp.sent_posts, 0))::int AS posts_pending_today,
  CASE
    WHEN coalesce(ppt.total_posts, 0) > 0 AND coalesce(cpp.sent_posts, 0) >= coalesce(ppt.total_posts, 0) THEN 'Sent'
    WHEN coalesce(cpp.sending_posts, 0) > 0 OR (coalesce(cpp.sent_posts, 0) > 0 AND coalesce(cpp.sent_posts, 0) < coalesce(ppt.total_posts, 0)) THEN 'Sending'
    ELSE 'Pending'
  END AS today_status,
  cpp.last_sent_at AS sent_at,
  cpp.last_sent_by AS sent_by_name,
  cpp.last_method AS delivery_method
FROM public.clusters c
LEFT JOIN public.profiles owner_p ON owner_p.id = c.owner_id
LEFT JOIN contact_agg ca ON ca.cluster_id = c.id
LEFT JOIN emd_agg ea ON ea.cluster_id = c.id
LEFT JOIN pool_post_totals ppt ON ppt.pool = c.pool
LEFT JOIN cluster_post_progress cpp ON cpp.cluster_id = c.id;

-- 3. Unified View: public.post_cluster_matrix (1-query Delivery Matrix: 22 clusters x today's posts)
CREATE OR REPLACE VIEW public.post_cluster_matrix
WITH (security_invoker = true) AS
SELECT
  pb.id AS post_id,
  pb.post_date,
  pb.title AS post_title,
  pb.channel AS post_channel,
  pb.scheduled_time,
  pb.sort_order,
  pb.created_at AS post_created_at,
  c.id AS cluster_id,
  c.name AS cluster_name,
  c.pool AS cluster_pool,
  (pb.channel = c.pool) AS applicable,
  pd.id AS delivery_id,
  CASE
    WHEN pb.channel <> c.pool THEN 'NA'
    ELSE coalesce(pd.status, 'Pending')
  END AS status,
  coalesce(pd.delivery_method, 'MANUAL') AS delivery_method,
  coalesce(pd.recipients_count, 0)::int AS recipients_count,
  coalesce(pd.excluded_dead, 0)::int AS excluded_dead,
  coalesce(pd.excluded_doubtful, 0)::int AS excluded_doubtful,
  pd.sent_at,
  pd.sent_by,
  p.full_name AS sent_by_name
FROM public.post_batches pb
CROSS JOIN public.clusters c
LEFT JOIN public.post_deliveries pd
  ON pd.batch_id = pb.id AND pd.cluster_id = c.id
LEFT JOIN public.profiles p
  ON p.id = pd.sent_by
WHERE pb.post_date = current_date
  AND pb.is_cancelled = false
ORDER BY c.pool DESC, c.name ASC, pb.sort_order ASC, pb.created_at ASC;

-- 4. Boss Stats View: Last 30 days posts per day & delivery completion % (excludes cancelled posts)
CREATE OR REPLACE VIEW public.v_daily_delivery_stats_30d
WITH (security_invoker = true) AS
WITH active_batches AS (
  SELECT id, post_date, channel
  FROM public.post_batches
  WHERE is_cancelled = false
    AND post_date >= current_date - 30
),
del_agg AS (
  SELECT
    ab.post_date,
    count(DISTINCT ab.id)::int AS posts_count,
    count(DISTINCT ab.id) FILTER (WHERE ab.channel = 'PASSENGER')::int AS pax_posts,
    count(DISTINCT ab.id) FILTER (WHERE ab.channel = 'CARGO')::int AS cargo_posts,
    count(pd.id)::int AS deliveries_total,
    count(pd.id) FILTER (WHERE pd.status = 'Sent')::int AS deliveries_sent,
    max(pd.sent_at) FILTER (WHERE pd.status = 'Sent') AS finished_at
  FROM active_batches ab
  LEFT JOIN public.post_deliveries pd ON pd.batch_id = ab.id
  GROUP BY ab.post_date
)
SELECT
  post_date,
  posts_count,
  pax_posts,
  cargo_posts,
  deliveries_sent,
  deliveries_total,
  CASE WHEN deliveries_total > 0 THEN round((deliveries_sent::numeric / deliveries_total::numeric) * 100)::int ELSE 0 END AS completion_pct,
  finished_at
FROM del_agg
ORDER BY post_date ASC;

-- 5. Boss Stats View: Staff performance (read-only deliveries marked per staff per day)
CREATE OR REPLACE VIEW public.v_staff_delivery_performance
WITH (security_invoker = true) AS
SELECT
  pb.post_date,
  pd.sent_by,
  coalesce(p.full_name, 'Desk Staff') AS staff_name,
  count(*)::int AS deliveries_sent,
  min(pd.sent_at) AS first_sent_at,
  max(pd.sent_at) AS last_sent_at
FROM public.post_deliveries pd
JOIN public.post_batches pb ON pb.id = pd.batch_id
LEFT JOIN public.profiles p ON p.id = pd.sent_by
WHERE pb.is_cancelled = false
  AND pd.status = 'Sent'
  AND pb.post_date >= current_date - 30
GROUP BY pb.post_date, pd.sent_by, p.full_name
ORDER BY pb.post_date DESC, deliveries_sent DESC;

-- 6. Boss Stats View: Deliveries sent per hour today
CREATE OR REPLACE VIEW public.v_deliveries_per_hour_today
WITH (security_invoker = true) AS
SELECT
  EXTRACT(HOUR FROM pd.sent_at)::int AS hour_of_day,
  count(*)::int AS deliveries_sent
FROM public.post_deliveries pd
JOIN public.post_batches pb ON pb.id = pd.batch_id
WHERE pb.post_date = current_date
  AND pb.is_cancelled = false
  AND pd.status = 'Sent'
  AND pd.sent_at IS NOT NULL
GROUP BY EXTRACT(HOUR FROM pd.sent_at)
ORDER BY hour_of_day ASC;


-- >>> FILE: 0007_desks_and_airlines.sql <<<
-- ============================================================================
-- AeroDesk CRM â€” Migration 0007: Desks, Airlines & Post Ownership
-- Adds:
--   1) profiles.desk ('PASSENGER' | 'CARGO' | 'BOTH' | null) for Qurban & Subhan
--   2) public.airlines table + starter seed (Batik Air default for Passenger,
--      Emirates SkyCargo default for Cargo, PIA, Qatar, Turkish Cargo, AirSial,
--      SereneAir, Etihad) + strict RLS (anon revoked)
--   3) post_batches.airline_id + campaign tag (backfilled for existing rows)
--   4) Postgres triggers enforcing desk channel isolation for staff (Admin & BOTH override)
--   5) Human-readable activity_log summaries for post deliveries (airline + campaign + cluster)
--   6) Updated public.post_cluster_matrix + Boss read-only public.v_airline_analytics
-- ============================================================================

-- 1. Team Desk Ownership on public.profiles
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS desk text CHECK (desk IN ('PASSENGER', 'CARGO', 'BOTH'));

CREATE INDEX IF NOT EXISTS idx_profiles_desk ON public.profiles (desk);

-- 2. Airlines table
CREATE TABLE IF NOT EXISTS public.airlines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL UNIQUE,
  code text NOT NULL,
  brand_color text NOT NULL DEFAULT '#c026d3',
  logo_url text NOT NULL DEFAULT '',
  is_default_for_desk text CHECK (is_default_for_desk IN ('PASSENGER', 'CARGO')),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Ensure at most one default airline per desk
CREATE UNIQUE INDEX IF NOT EXISTS uq_airlines_default_per_desk
  ON public.airlines (is_default_for_desk)
  WHERE is_default_for_desk IS NOT NULL;

-- Seed default & common airlines (idempotent)
INSERT INTO public.airlines (name, code, brand_color, logo_url, is_default_for_desk)
VALUES
  ('Batik Air', 'OD', '#c026d3', '', 'PASSENGER'),
  ('Emirates SkyCargo', 'EK', '#dc2626', '', 'CARGO'),
  ('PIA', 'PK', '#059669', '', NULL),
  ('Qatar Airways', 'QR', '#7c2d12', '', NULL),
  ('Turkish Cargo', 'TK', '#b91c1c', '', NULL),
  ('AirSial', 'PF', '#0284c7', '', NULL),
  ('SereneAir', 'ER', '#ea580c', '', NULL),
  ('Etihad Airways', 'EY', '#b45309', '', NULL)
ON CONFLICT (name) DO NOTHING;

-- RLS on public.airlines
REVOKE ALL ON TABLE public.airlines FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.airlines TO authenticated;

ALTER TABLE public.airlines ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS airlines_select ON public.airlines;
CREATE POLICY airlines_select ON public.airlines
  FOR SELECT TO authenticated
  USING (public.has_profile());

DROP POLICY IF EXISTS airlines_insert ON public.airlines;
CREATE POLICY airlines_insert ON public.airlines
  FOR INSERT TO authenticated
  WITH CHECK (public.is_staff_or_admin());

DROP POLICY IF EXISTS airlines_update ON public.airlines;
CREATE POLICY airlines_update ON public.airlines
  FOR UPDATE TO authenticated
  USING (public.is_staff_or_admin())
  WITH CHECK (public.is_staff_or_admin());

DROP POLICY IF EXISTS airlines_delete ON public.airlines;
CREATE POLICY airlines_delete ON public.airlines
  FOR DELETE TO authenticated
  USING (public.is_admin());

-- 3. Link post_batches -> airlines + add campaign tag
ALTER TABLE public.post_batches
  ADD COLUMN IF NOT EXISTS airline_id uuid REFERENCES public.airlines(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS campaign text NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_post_batches_airline_date
  ON public.post_batches (airline_id, post_date DESC);

-- Backfill existing post_batches so every row has an airline
UPDATE public.post_batches pb
SET airline_id = (
  SELECT a.id FROM public.airlines a
  WHERE a.is_default_for_desk = pb.channel
  LIMIT 1
)
WHERE pb.airline_id IS NULL;

-- 4. Postgres Desk Isolation Guards (Staff locked to own desk; Admin & desk='BOTH' can override)
CREATE OR REPLACE FUNCTION public.trg_enforce_desk_post_batch()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_role text;
  v_desk text;
BEGIN
  IF auth.uid() IS NOT NULL THEN
    SELECT role, desk INTO v_role, v_desk
    FROM public.profiles
    WHERE id = auth.uid();

    IF v_role = 'boss' THEN
      RAISE EXCEPTION 'Read-only access: Boss accounts cannot create or edit posts';
    END IF;

    IF v_role = 'staff' AND v_desk IN ('PASSENGER', 'CARGO') AND NEW.channel <> v_desk THEN
      RAISE EXCEPTION 'Desk violation: % desk operator cannot create or edit % channel posts', v_desk, NEW.channel;
    END IF;
  END IF;

  -- Default airline automatically if omitted
  IF NEW.airline_id IS NULL THEN
    SELECT id INTO NEW.airline_id
    FROM public.airlines
    WHERE is_default_for_desk = NEW.channel
    LIMIT 1;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_post_batches_desk_guard ON public.post_batches;
CREATE TRIGGER trg_post_batches_desk_guard
  BEFORE INSERT OR UPDATE ON public.post_batches
  FOR EACH ROW EXECUTE FUNCTION public.trg_enforce_desk_post_batch();

CREATE OR REPLACE FUNCTION public.trg_enforce_desk_post_delivery()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_role text;
  v_desk text;
  v_cluster_pool text;
BEGIN
  IF auth.uid() IS NOT NULL THEN
    SELECT role, desk INTO v_role, v_desk
    FROM public.profiles
    WHERE id = auth.uid();

    IF v_role = 'boss' THEN
      RAISE EXCEPTION 'Read-only access: Boss accounts cannot modify post deliveries';
    END IF;

    SELECT pool INTO v_cluster_pool FROM public.clusters WHERE id = NEW.cluster_id;
    IF v_role = 'staff' AND v_desk IN ('PASSENGER', 'CARGO') AND v_cluster_pool IS NOT NULL AND v_cluster_pool <> v_desk THEN
      RAISE EXCEPTION 'Desk violation: % desk operator cannot send posts to % clusters', v_desk, v_cluster_pool;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_post_deliveries_desk_guard ON public.post_deliveries;
CREATE TRIGGER trg_post_deliveries_desk_guard
  BEFORE INSERT OR UPDATE ON public.post_deliveries
  FOR EACH ROW EXECUTE FUNCTION public.trg_enforce_desk_post_delivery();

-- 5. Upgrade Activity Log Trigger for rich, human-readable post delivery entries:
--    e.g. "Qurban shared Batik Air post 'Lahore-Sydney' to PAX-07"
--         "Subhan sent Cargo post (Emirates SkyCargo) to CGO-02"
CREATE OR REPLACE FUNCTION public.trg_write_activity_log()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_actor uuid := auth.uid();
  v_summary text;
  v_entity_id text;
  v_cluster_name text;
  v_airline_name text;
  v_post_channel text;
  v_post_label text;
BEGIN
  IF TG_TABLE_NAME = 'emds' THEN
    IF TG_OP = 'INSERT' THEN
      v_entity_id := NEW.id::text;
      v_summary := format('Added EMD %s (%s Â· %s %s)', NEW.emd_number, NEW.list, NEW.currency, NEW.amount);
    ELSIF TG_OP = 'UPDATE' THEN
      v_entity_id := NEW.id::text;
      IF OLD.status IS DISTINCT FROM NEW.status THEN
        v_summary := format('EMD %s status changed: %s â†’ %s', NEW.emd_number, OLD.status, NEW.status);
      ELSE
        v_summary := format('Updated EMD %s (%s)', NEW.emd_number, NEW.status);
      END IF;
    ELSIF TG_OP = 'DELETE' THEN
      v_entity_id := OLD.id::text;
      v_summary := format('Deleted EMD %s (%s)', OLD.emd_number, OLD.list);
    END IF;
  ELSIF TG_TABLE_NAME = 'agents' THEN
    IF TG_OP = 'INSERT' THEN
      v_entity_id := NEW.id::text;
      v_summary := format('Added %s agent %s (%s)', NEW.list, NEW.name, NEW.code);
    ELSIF TG_OP = 'UPDATE' THEN
      v_entity_id := NEW.id::text;
      IF OLD.final_status IS DISTINCT FROM NEW.final_status THEN
        v_summary := format('Agent %s status changed: %s â†’ %s', NEW.name, OLD.final_status, NEW.final_status);
      ELSE
        RETURN COALESCE(NEW, OLD);
      END IF;
    ELSIF TG_OP = 'DELETE' THEN
      v_entity_id := OLD.id::text;
      v_summary := format('Deleted %s agent %s (%s)', OLD.list, OLD.name, OLD.code);
    END IF;
  ELSIF TG_TABLE_NAME = 'clusters' THEN
    IF TG_OP = 'INSERT' THEN
      v_entity_id := NEW.id::text;
      v_summary := format('Created %s cluster %s (limit %s)', NEW.pool, NEW.name, NEW.size_limit);
    ELSIF TG_OP = 'UPDATE' THEN
      v_entity_id := NEW.id::text;
      v_summary := format('Updated cluster %s (%s Â· limit %s)', NEW.name, NEW.pool, NEW.size_limit);
    ELSIF TG_OP = 'DELETE' THEN
      v_entity_id := OLD.id::text;
      v_summary := format('Deleted %s cluster %s', OLD.pool, OLD.name);
    END IF;
  ELSIF TG_TABLE_NAME = 'post_deliveries' THEN
    IF TG_OP = 'INSERT' OR TG_OP = 'UPDATE' THEN
      IF NEW.status = 'Sent' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'Sent') THEN
        v_entity_id := NEW.id::text;
        SELECT name INTO v_cluster_name FROM public.clusters WHERE id = NEW.cluster_id;
        SELECT
          pb.channel,
          COALESCE(NULLIF(trim(pb.campaign), ''), NULLIF(trim(pb.title), '')),
          COALESCE(a.name, CASE WHEN pb.channel = 'CARGO' THEN 'Cargo' ELSE 'Batik Air' END)
        INTO v_post_channel, v_post_label, v_airline_name
        FROM public.post_batches pb
        LEFT JOIN public.airlines a ON a.id = pb.airline_id
        WHERE pb.id = NEW.batch_id;

        IF v_post_channel = 'CARGO' THEN
          IF v_post_label IS NOT NULL THEN
            v_summary := format('sent Cargo post (%s Â· ''%s'') to %s', v_airline_name, v_post_label, COALESCE(v_cluster_name, NEW.cluster_id::text));
          ELSE
            v_summary := format('sent Cargo post (%s) to %s', v_airline_name, COALESCE(v_cluster_name, NEW.cluster_id::text));
          END IF;
        ELSE
          IF v_post_label IS NOT NULL THEN
            v_summary := format('shared %s post ''%s'' to %s', v_airline_name, v_post_label, COALESCE(v_cluster_name, NEW.cluster_id::text));
          ELSE
            v_summary := format('shared %s post to %s', v_airline_name, COALESCE(v_cluster_name, NEW.cluster_id::text));
          END IF;
        END IF;
      ELSE
        RETURN NEW;
      END IF;
    ELSIF TG_OP = 'DELETE' THEN
      v_entity_id := OLD.id::text;
      v_summary := format('Removed delivery record for cluster %s', OLD.cluster_id::text);
    END IF;
  ELSIF TG_TABLE_NAME = 'daily_updates' THEN
    IF TG_OP = 'INSERT' THEN
      v_entity_id := NEW.id::text;
      v_summary := format('Submitted Today''s EMD Update for %s (%s checked, %s changed)', NEW.list, NEW.emds_checked, NEW.emds_changed);
    ELSE
      RETURN COALESCE(NEW, OLD);
    END IF;
  END IF;

  INSERT INTO public.activity_log (user_id, action, entity_type, entity_id, summary)
  VALUES (v_actor, TG_OP, TG_TABLE_NAME, v_entity_id, COALESCE(v_summary, TG_OP || ' ' || TG_TABLE_NAME));

  RETURN COALESCE(NEW, OLD);
END;
$$;

-- 6. Update public.post_cluster_matrix to include Airline & Owner Desk metadata
DROP VIEW IF EXISTS public.post_cluster_matrix;
CREATE VIEW public.post_cluster_matrix
WITH (security_invoker = true) AS
SELECT
  pb.id AS post_id,
  pb.post_date,
  pb.title AS post_title,
  pb.campaign,
  pb.channel AS post_channel,
  pb.airline_id,
  coalesce(a.name, CASE WHEN pb.channel = 'CARGO' THEN 'Cargo' ELSE 'Batik Air' END) AS airline_name,
  coalesce(a.code, CASE WHEN pb.channel = 'CARGO' THEN 'CG' ELSE 'OD' END) AS airline_code,
  coalesce(a.brand_color, '#c026d3') AS airline_color,
  coalesce(a.logo_url, '') AS airline_logo_url,
  pb.created_by,
  coalesce(creator_p.full_name, 'Desk Staff') AS created_by_name,
  coalesce(creator_p.desk, pb.channel) AS owner_desk,
  pb.scheduled_time,
  pb.sort_order,
  pb.created_at AS post_created_at,
  c.id AS cluster_id,
  c.name AS cluster_name,
  c.pool AS cluster_pool,
  (pb.channel = c.pool AND (pd.id IS NOT NULL OR NOT EXISTS (SELECT 1 FROM public.post_deliveries pdx WHERE pdx.batch_id = pb.id))) AS applicable,
  pd.id AS delivery_id,
  CASE
    WHEN pb.channel <> c.pool OR (pd.id IS NULL AND EXISTS (SELECT 1 FROM public.post_deliveries pdx WHERE pdx.batch_id = pb.id)) THEN 'NA'
    ELSE coalesce(pd.status, 'Pending')
  END AS status,
  coalesce(pd.delivery_method, 'MANUAL') AS delivery_method,
  coalesce(pd.recipients_count, 0)::int AS recipients_count,
  coalesce(pd.excluded_dead, 0)::int AS excluded_dead,
  coalesce(pd.excluded_doubtful, 0)::int AS excluded_doubtful,
  pd.sent_at,
  pd.sent_by,
  sender_p.full_name AS sent_by_name
FROM public.post_batches pb
CROSS JOIN public.clusters c
LEFT JOIN public.airlines a ON a.id = pb.airline_id
LEFT JOIN public.profiles creator_p ON creator_p.id = pb.created_by
LEFT JOIN public.post_deliveries pd
  ON pd.batch_id = pb.id AND pd.cluster_id = c.id
LEFT JOIN public.profiles sender_p
  ON sender_p.id = pd.sent_by
WHERE pb.post_date = current_date
  AND pb.is_cancelled = false
ORDER BY c.pool DESC, c.name ASC, pb.sort_order ASC, pb.created_at ASC;

-- 7. Boss Read-Only Airline Analytics View (7-day & 30-day posts, deliveries & clusters reached)
CREATE OR REPLACE VIEW public.v_airline_analytics
WITH (security_invoker = true) AS
SELECT
  a.id AS airline_id,
  a.name AS airline_name,
  a.code AS airline_code,
  a.brand_color,
  a.logo_url,
  count(DISTINCT pb.id) FILTER (WHERE pb.is_cancelled = false AND pb.post_date >= current_date - 7)::int AS posts_7d,
  count(DISTINCT pb.id) FILTER (WHERE pb.is_cancelled = false AND pb.post_date >= current_date - 30)::int AS posts_30d,
  count(pd.id) FILTER (WHERE pb.is_cancelled = false AND pd.status = 'Sent' AND pb.post_date >= current_date - 7)::int AS deliveries_sent_7d,
  count(pd.id) FILTER (WHERE pb.is_cancelled = false AND pd.status = 'Sent' AND pb.post_date >= current_date - 30)::int AS deliveries_sent_30d,
  count(pd.id) FILTER (WHERE pb.is_cancelled = false AND pb.post_date >= current_date - 30)::int AS deliveries_total_30d,
  coalesce(
    array_agg(DISTINCT c.name ORDER BY c.name) FILTER (
      WHERE pb.is_cancelled = false AND pd.status = 'Sent' AND pb.post_date >= current_date - 30 AND c.name IS NOT NULL
    ),
    ARRAY[]::text[]
  ) AS clusters_reached
FROM public.airlines a
LEFT JOIN public.post_batches pb ON pb.airline_id = a.id
LEFT JOIN public.post_deliveries pd ON pd.batch_id = pb.id
LEFT JOIN public.clusters c ON c.id = pd.cluster_id
GROUP BY a.id, a.name, a.code, a.brand_color, a.logo_url
ORDER BY posts_30d DESC, a.name ASC;

-- 8. Explicit view privileges (authenticated read only, anon zero access)
REVOKE ALL ON TABLE public.cluster_overview FROM anon;
REVOKE ALL ON TABLE public.post_cluster_matrix FROM anon;
REVOKE ALL ON TABLE public.v_daily_delivery_stats_30d FROM anon;
REVOKE ALL ON TABLE public.v_staff_delivery_performance FROM anon;
REVOKE ALL ON TABLE public.v_deliveries_per_hour_today FROM anon;
REVOKE ALL ON TABLE public.v_airline_analytics FROM anon;

GRANT SELECT ON TABLE public.cluster_overview TO authenticated;
GRANT SELECT ON TABLE public.post_cluster_matrix TO authenticated;
GRANT SELECT ON TABLE public.v_daily_delivery_stats_30d TO authenticated;
GRANT SELECT ON TABLE public.v_staff_delivery_performance TO authenticated;
GRANT SELECT ON TABLE public.v_deliveries_per_hour_today TO authenticated;
GRANT SELECT ON TABLE public.v_airline_analytics TO authenticated;

-- 9. Enable Supabase Realtime on airlines
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.airlines; EXCEPTION WHEN duplicate_object THEN NULL; END;
  END IF;
END $$;


-- >>> FILE: 0008_fix_audit_trigger.sql <<<
-- ============================================================================
-- AeroDesk CRM â€” Migration 0008: Fix trg_set_audit_fields for public.agents
-- Fixes PL/pgSQL error: `record "new" has no field "created_by"` on agent INSERT
-- ============================================================================

CREATE OR REPLACE FUNCTION public.trg_set_audit_fields()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  IF TG_TABLE_NAME = 'emds' THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.created_by IS NULL THEN
        NEW.created_by := auth.uid();
      END IF;
      IF NEW.updated_by IS NULL THEN
        NEW.updated_by := auth.uid();
      END IF;
      NEW.updated_at := now();
    ELSIF TG_OP = 'UPDATE' THEN
      NEW.updated_at := now();
      NEW.updated_by := COALESCE(auth.uid(), NEW.updated_by);
    END IF;
  ELSE
    NEW.updated_at := now();
    NEW.updated_by := COALESCE(auth.uid(), NEW.updated_by);
  END IF;
  RETURN NEW;
END;
$$;

