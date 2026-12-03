#!/bin/sh
set -e

# Platform superadmin panel (optional, deploy/SUPERADMIN.md). `mezon_platform` is separate from
# `mezon_app`: it is the only role that can read the platform_* tables and see every organization.
# Runs by itself on a fresh database; on an existing one run it once by hand:
#   docker compose exec postgres sh /docker-entrypoint-initdb.d/02-platform-role.sh
# Without MEZON_PLATFORM_DB_PASSWORD nothing happens and the panel stays off.
if [ -z "$MEZON_PLATFORM_DB_PASSWORD" ]; then
  echo "MEZON_PLATFORM_DB_PASSWORD is empty: platform role left untouched."
  exit 0
fi

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
  DO \$\$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'mezon_platform') THEN
      CREATE ROLE mezon_platform WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS PASSWORD '$MEZON_PLATFORM_DB_PASSWORD';
    ELSE
      ALTER ROLE mezon_platform WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS PASSWORD '$MEZON_PLATFORM_DB_PASSWORD';
    END IF;
  END
  \$\$;
EOSQL
echo "Role mezon_platform is ready."
