-- MANUAL PREFLIGHT, TEST PROJECT ONLY: qyijyrcbzalvqiautvjf.
-- Do not execute without separate approval. Before executing, verify the
-- project ref in the dashboard or the ref-scoped Management API request.
-- PostgreSQL's database name alone does not identify a Supabase project.
-- Provision separately from the community migration. Never copy to production.
begin;

do $provision_test_marker$
declare
  database_oid oid;
  database_owner oid;
begin
  select d.oid, d.datdba into strict database_oid, database_owner
    from pg_catalog.pg_database d where d.datname = pg_catalog.current_database();
  if not pg_catalog.pg_has_role(current_user, database_owner, 'USAGE') then
    raise exception 'FishPort test marker must be provisioned by the database owner';
  end if;

  -- No IF NOT EXISTS: refuse to overwrite or relabel any existing schema.
  execute pg_catalog.format('CREATE SCHEMA fishport_test_guard AUTHORIZATION %I',
    pg_catalog.pg_get_userbyid(database_owner));
  revoke all on schema fishport_test_guard from public, anon, authenticated, service_role;
  execute pg_catalog.format('COMMENT ON SCHEMA fishport_test_guard IS %L',
    'fishport:test-project=qyijyrcbzalvqiautvjf;database-oid=' || database_oid::text);
end;
$provision_test_marker$;

commit;
