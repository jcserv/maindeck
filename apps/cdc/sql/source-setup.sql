\set ON_ERROR_STOP on
\set role_name debezium
\set source_name docker
\getenv source_name CDC_SOURCE
\set instance_name ''
\getenv instance_name CDC_INSTANCE
SELECT concat_ws('_', 'maindeck_cdc', :'source_name', nullif(:'instance_name', '')) AS publication_name
\gset
\getenv excluded_tables CDC_EXCLUDED_TABLES
\getenv role_name CDC_SOURCE_USER
\getenv role_password CDC_SOURCE_PASSWORD
\getenv publication_name CDC_PUBLICATION_NAME

\if :{?excluded_tables}
\else
  \warn 'CDC_EXCLUDED_TABLES is not set; load apps/cdc/config.env first'
  SELECT 1/0;
\endif
\if :{?role_password}
\else
  \warn 'CDC_SOURCE_PASSWORD is not set; load apps/cdc/.env first'
  SELECT 1/0;
\endif

SET lock_timeout = '5s';
SET statement_timeout = '30s';
SET idle_in_transaction_session_timeout = '10s';
SET client_min_messages = warning;

CREATE TEMP TABLE excluded AS
SELECT trim(name) AS name
FROM unnest(string_to_array(:'excluded_tables', ',')) AS name;

DO $$
DECLARE
  missing text;
BEGIN
  SELECT string_agg(e.name, ', ') INTO missing
  FROM excluded e
  WHERE to_regclass(format('public.%I', e.name)) IS NULL;
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'CDC_EXCLUDED_TABLES names tables that do not exist in public: %', missing;
  END IF;
END
$$;

CREATE SCHEMA IF NOT EXISTS cdc;

CREATE TABLE IF NOT EXISTS cdc.heartbeat (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cdc.table_event (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  table_name text NOT NULL,
  kind text NOT NULL,
  effective_lsn bigint NOT NULL DEFAULT (pg_current_wal_insert_lsn() - '0/0'::pg_lsn)::bigint,
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO cdc.table_event (table_name, kind, effective_lsn)
SELECT '', 'bootstrap', 0
WHERE NOT EXISTS (SELECT 1 FROM cdc.table_event);

CREATE TABLE IF NOT EXISTS cdc.signal (
  id varchar(42) PRIMARY KEY,
  type varchar(32) NOT NULL,
  data varchar(2048)
);

CREATE OR REPLACE FUNCTION cdc.record_truncate() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO cdc.table_event (table_name, kind) VALUES (TG_TABLE_NAME, 'truncate');
  RETURN NULL;
END
$$;

CREATE TEMP TABLE captured AS
SELECT n.nspname AS schema_name, c.relname AS table_name, c.relreplident AS replica_identity
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind IN ('r', 'p')
  AND NOT c.relispartition
  AND n.nspname IN ('public', 'cdc')
  AND NOT (n.nspname = 'public' AND c.relname IN (SELECT name FROM excluded));

SELECT format('ALTER TABLE %I.%I REPLICA IDENTITY FULL', schema_name, table_name)
FROM captured
WHERE replica_identity <> 'f'
ORDER BY 1
\gexec

SELECT format(
  'CREATE TRIGGER cdc_record_truncate AFTER TRUNCATE ON %I.%I FOR EACH STATEMENT EXECUTE FUNCTION cdc.record_truncate()',
  schema_name, table_name)
FROM captured
WHERE schema_name = 'public'
  AND NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'cdc_record_truncate'
      AND tgrelid = format('%I.%I', schema_name, table_name)::regclass
  )
ORDER BY 1
\gexec

SELECT format('CREATE ROLE %I', :'role_name')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'role_name')
\gexec
ALTER ROLE :"role_name" WITH LOGIN REPLICATION PASSWORD :'role_password';

SELECT format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), :'role_name')
\gexec
GRANT USAGE ON SCHEMA public, cdc TO :"role_name";
GRANT INSERT ON cdc.heartbeat, cdc.table_event, cdc.signal TO :"role_name";
SELECT format('GRANT SELECT ON %I.%I TO %I', schema_name, table_name, :'role_name')
FROM captured
ORDER BY 1
\gexec
SELECT format('REVOKE ALL ON public.%I FROM %I', name, :'role_name')
FROM excluded
\gexec

SELECT format('CREATE PUBLICATION %I', :'publication_name')
WHERE NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = :'publication_name')
\gexec
SELECT format('ALTER PUBLICATION %I SET TABLE %s', :'publication_name',
  string_agg(format('%I.%I', schema_name, table_name), ', ' ORDER BY schema_name, table_name))
FROM captured
\gexec

SELECT schemaname, tablename
FROM pg_publication_tables
WHERE pubname = :'publication_name'
ORDER BY 1, 2;
