#!/bin/sh
set -e

# The password goes in as a psql variable and is quoted by the server (format %L), never pasted
# into the SQL text: a password with a quote or a backslash used to break this script (or run as
# SQL).
psql -v ON_ERROR_STOP=1 -v app_password="$MEZON_APP_DB_PASSWORD" \
  --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'EOSQL'
SELECT format(
  '%s ROLE mezon_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS PASSWORD %L',
  CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mezon_app') THEN 'ALTER' ELSE 'CREATE' END,
  :'app_password'
) \gexec

SELECT format(
  '%s ROLE mezon_auth_owner WITH NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS',
  CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mezon_auth_owner') THEN 'ALTER' ELSE 'CREATE' END
) \gexec

-- The platform superadmin role (deploy/SUPERADMIN.md). Created here without a login, and only when
-- missing, so that a backup restored on a fresh server finds the role its grants and policies
-- name. The migrate step gives it a password and LOGIN when MEZON_PLATFORM_DB_PASSWORD is set.
SELECT 'CREATE ROLE mezon_platform WITH NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mezon_platform') \gexec
EOSQL
