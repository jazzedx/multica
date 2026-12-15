set client_min_messages = warning;
-- Second half of demo/load.sh: runs inside the same transaction after the
-- snapshot has been copied into the demo_stage schema.
do $$
declare
  r record;
  shift int;
  cols text;
  progress boolean;
  last_error text;
  domain text := current_setting('demo.email_domain', true);
  presenter text := current_setting('demo.member', true);
begin
  -- Move every date and timestamp by whole days so hourly and daily buckets
  -- keep their alignment and the anchor day becomes today.
  select current_date - anchor into shift from demo_stage.meta;
  for r in
    select table_name, column_name, data_type
    from information_schema.columns
    where table_schema = 'demo_stage' and table_name <> 'meta'
      and data_type in ('date', 'timestamp with time zone', 'timestamp without time zone')
  loop
    execute format('update demo_stage.%I set %I = %I + %s', r.table_name, r.column_name, r.column_name,
      case when r.data_type = 'date' then shift::text else format('make_interval(days => %s)', shift) end);
  end loop;

  if coalesce(domain, '') <> '' then
    update demo_stage."user" set email = 'multica-demo-' || split_part(email, '@', 1) || '@' || domain;
  end if;

  -- Copy by column name so columns added by later migrations take their
  -- defaults; a dropped or renamed column fails the whole load. Some older
  -- tables still carry foreign keys, so retry in rounds until every table is
  -- in (each attempt is its own subtransaction).
  create temp table demo_pending on commit drop as
    select table_name::text as t from information_schema.tables
    where table_schema = 'demo_stage' and table_name <> 'meta';
  loop
    progress := false;
    last_error := null;
    for r in select t from demo_pending order by t loop
      select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into cols
      from information_schema.columns
      where table_schema = 'demo_stage' and table_name = r.t;
      begin
        execute format('insert into public.%I (%s) select %s from demo_stage.%I', r.t, cols, cols, r.t);
        delete from demo_pending where t = r.t;
        progress := true;
      exception when foreign_key_violation then
        last_error := r.t || ': ' || sqlerrm;
      end;
    end loop;
    exit when not exists (select 1 from demo_pending);
    if not progress then
      raise exception 'demo load cannot satisfy foreign keys: %', last_error;
    end if;
  end loop;

  if coalesce(presenter, '') <> '' then
    if not exists (select 1 from "user" where email = presenter and deleted_at is null) then
      raise exception 'presenter account % does not exist', presenter;
    end if;
    insert into member (workspace_id, user_id, role)
    select w.id, u.id, 'admin'
    from demo_stage.workspace w, "user" u
    where u.email = presenter and u.deleted_at is null
      and not exists (select 1 from member m where m.workspace_id = w.id and m.user_id = u.id);
  end if;
end $$;

drop schema demo_stage cascade;
