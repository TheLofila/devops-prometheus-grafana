SELECT json_build_object(
    'user', current_user,
    'database', current_database(),
    'connect', has_database_privilege(current_user, current_database(), 'CONNECT'),
    'statistics', pg_has_role(current_user, 'pg_read_all_stats', 'member'),
    'admin', r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls,
    'can_create', has_schema_privilege(current_user, 'public', 'CREATE') OR
        has_database_privilege(current_user, current_database(), 'CREATE'),
    'can_write', EXISTS (
        SELECT FROM pg_tables t
        WHERE t.schemaname = 'public'
          AND has_table_privilege(current_user, format('%I.%I',t.schemaname,t.tablename),
              'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER,REFERENCES')
    ),
    'visible_stats', (SELECT count(*) FROM pg_stat_database)
) FROM pg_roles r WHERE rolname = current_user;
