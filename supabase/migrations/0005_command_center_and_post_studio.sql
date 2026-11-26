-- ============================================================================
-- AeroDesk CRM — Migration 0005: Boss Command Center + Post Studio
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
