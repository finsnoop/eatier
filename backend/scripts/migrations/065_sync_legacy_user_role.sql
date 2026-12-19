-- Migration 065: keep the legacy users.role column in step with user_roles.
-- Roles are assigned through user_roles, but several screens and reports still read
-- users.role, which stayed at its 'normal_user' default; admins saw every account as a
-- normal user and the role counters were all zero. A trigger now mirrors the highest
-- role into users.role, and existing users are backfilled.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'role')
     OR to_regclass('public.user_roles') IS NULL THEN
    RETURN;
  END IF;

  CREATE OR REPLACE FUNCTION itiyum_primary_role(p_user UUID) RETURNS TEXT AS $fn$
    SELECT slug FROM (
      SELECT lower(regexp_replace(trim(r.name), '[[:space:]_-]+', '_', 'g')) AS slug
      FROM user_roles ur JOIN roles r ON r.id = ur.role_id
      WHERE ur.user_id = p_user
    ) s
    ORDER BY CASE slug WHEN 'itiyum_admin' THEN 1 WHEN 'business_owner' THEN 2 WHEN 'specialist' THEN 3
                       WHEN 'food_enthusiast' THEN 4 WHEN 'normal_user' THEN 5 ELSE 6 END
    LIMIT 1
  $fn$ LANGUAGE sql STABLE;

  CREATE OR REPLACE FUNCTION itiyum_sync_user_role() RETURNS TRIGGER AS $fn$
  DECLARE
    target UUID := COALESCE(NEW.user_id, OLD.user_id);
  BEGIN
    UPDATE users SET role = COALESCE(itiyum_primary_role(target), 'normal_user') WHERE id = target;
    RETURN NULL;
  END;
  $fn$ LANGUAGE plpgsql;

  DROP TRIGGER IF EXISTS trg_sync_user_role ON user_roles;
  CREATE TRIGGER trg_sync_user_role
    AFTER INSERT OR UPDATE OR DELETE ON user_roles
    FOR EACH ROW EXECUTE FUNCTION itiyum_sync_user_role();

  UPDATE users u SET role = itiyum_primary_role(u.id)
  WHERE itiyum_primary_role(u.id) IS NOT NULL AND u.role IS DISTINCT FROM itiyum_primary_role(u.id);
END $$;
