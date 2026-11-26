-- ============================================================================
-- AeroDesk CRM — Migration 0007: Desks, Airlines & Post Ownership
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
            v_summary := format('sent Cargo post (%s · ''%s'') to %s', v_airline_name, v_post_label, COALESCE(v_cluster_name, NEW.cluster_id::text));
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
