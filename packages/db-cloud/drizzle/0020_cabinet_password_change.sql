-- Cabinet password change (audit 2026-12, finding 4).
-- The API role (mezon_app) has no rights on cloud_login_identities and keeps none. Two narrow
-- SECURITY DEFINER functions, owned by mezon_auth_owner like auth_lookup_login, let a signed-in
-- user read and replace the hash of THEIR OWN login only: both refuse an organization other than
-- the one of the current tenant context (mezon_current_organization_id()).
GRANT UPDATE ("password_hash", "updated_at_ms") ON TABLE "cloud_login_identities" TO mezon_auth_owner;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION mezon_current_organization_id() TO mezon_auth_owner;--> statement-breakpoint
CREATE OR REPLACE FUNCTION auth_user_password_hash(p_org_id text, p_user_id text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_hash text;
BEGIN
  IF p_org_id IS NULL OR p_org_id <> public.mezon_current_organization_id()::text THEN
    RAISE EXCEPTION 'auth_user_password_hash: organization does not match the tenant context'
      USING ERRCODE = '42501';
  END IF;
  SELECT i.password_hash INTO v_hash
    FROM public.cloud_login_identities i
   WHERE i.org_id = p_org_id AND i.user_id = p_user_id;
  RETURN v_hash;
END;
$$;--> statement-breakpoint
ALTER FUNCTION auth_user_password_hash(text, text) OWNER TO mezon_auth_owner;--> statement-breakpoint
REVOKE ALL ON FUNCTION auth_user_password_hash(text, text) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION auth_user_password_hash(text, text) TO mezon_app;--> statement-breakpoint
CREATE OR REPLACE FUNCTION auth_change_password(
  p_org_id text,
  p_user_id text,
  p_new_hash text,
  p_now_ms bigint
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_rows integer;
BEGIN
  IF p_org_id IS NULL OR p_org_id <> public.mezon_current_organization_id()::text THEN
    RAISE EXCEPTION 'auth_change_password: organization does not match the tenant context'
      USING ERRCODE = '42501';
  END IF;
  -- Only an Argon2id hash is ever stored: a caller bug cannot write a plain password here.
  IF p_new_hash IS NULL OR p_new_hash NOT LIKE '$argon2id$%' THEN
    RAISE EXCEPTION 'auth_change_password: not an argon2id hash' USING ERRCODE = '22023';
  END IF;
  UPDATE public.cloud_login_identities
     SET password_hash = p_new_hash, updated_at_ms = p_now_ms
   WHERE org_id = p_org_id AND user_id = p_user_id;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows = 1;
END;
$$;--> statement-breakpoint
ALTER FUNCTION auth_change_password(text, text, text, bigint) OWNER TO mezon_auth_owner;--> statement-breakpoint
REVOKE ALL ON FUNCTION auth_change_password(text, text, text, bigint) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION auth_change_password(text, text, text, bigint) TO mezon_app;
