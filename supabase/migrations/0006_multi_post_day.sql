-- ============================================================================
-- AeroDesk CRM — Migration 0006: Multi-Post Day Override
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
