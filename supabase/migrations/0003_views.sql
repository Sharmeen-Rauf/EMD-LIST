-- ============================================================================
-- AeroDesk CRM — Migration 0003: Dashboard & Reporting SQL Views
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
  (coalesce(h.old_status, 'New') || ' → ' || h.new_status) AS transition_label,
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
