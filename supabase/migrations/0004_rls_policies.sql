-- ============================================================================
-- AeroDesk CRM — Migration 0004: Strict Row Level Security (RLS) Policies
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
