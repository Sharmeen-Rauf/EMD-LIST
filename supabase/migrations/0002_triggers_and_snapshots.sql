-- ============================================================================
-- AeroDesk CRM — Migration 0002: Triggers, Integrity Guards, RPCs & Realtime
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
      format('Moved %s (%s): %s → %s', COALESCE(NULLIF(NEW.email, ''), NEW.contact_person, 'Recipient'), NEW.list, v_old_name, v_new_name)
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
      v_summary := format('Added EMD %s (%s · %s %s)', NEW.emd_number, NEW.list, NEW.currency, NEW.amount);
    ELSIF TG_OP = 'UPDATE' THEN
      v_entity_id := NEW.id::text;
      IF OLD.status IS DISTINCT FROM NEW.status THEN
        v_summary := format('EMD %s status changed: %s → %s', NEW.emd_number, OLD.status, NEW.status);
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
        v_summary := format('Agent %s status changed: %s → %s', NEW.name, OLD.final_status, NEW.final_status);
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
      v_summary := format('Updated cluster %s (%s · limit %s)', NEW.name, NEW.pool, NEW.size_limit);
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
