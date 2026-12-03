#!/bin/sh
set -e

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
  DO \$\$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mezon_app') THEN
      CREATE ROLE mezon_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS PASSWORD '$MEZON_APP_DB_PASSWORD';
    ELSE
      ALTER ROLE mezon_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS PASSWORD '$MEZON_APP_DB_PASSWORD';
    END IF;
    -- The platform superadmin role (deploy/SUPERADMIN.md). Created here without a login so that a
    -- backup restored on a fresh server finds the role its grants and policies name; the migrate
    -- step gives it a password and LOGIN when MEZON_PLATFORM_DB_PASSWORD is set.
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mezon_platform') THEN
      CREATE ROLE mezon_platform WITH NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mezon_auth_owner') THEN
      CREATE ROLE mezon_auth_owner WITH NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
    ELSE
      ALTER ROLE mezon_auth_owner WITH NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
    END IF;
  END
  \$\$;
EOSQL
