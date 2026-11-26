-- ============================================================================
-- AeroDesk CRM — Migration 0008: Fix trg_set_audit_fields for public.agents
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
