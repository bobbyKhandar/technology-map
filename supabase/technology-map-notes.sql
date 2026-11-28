create schema technology_map;
revoke all on schema technology_map from public, anon, authenticated;
grant usage on schema technology_map to service_role;

create table technology_map.catalogs (
  owner_id text primary key
);

create table technology_map.topics (
  owner_id text not null references technology_map.catalogs(owner_id),
  id text not null,
  name text not null,
  normalized_name text not null,
  description text not null default '',
  resources jsonb not null default '[]' check (jsonb_typeof(resources) = 'array'),
  primary key (owner_id, id)
);

create table technology_map.placements (
  owner_id text not null,
  mode text not null check (mode in ('theory', 'practical')),
  topic_id text not null,
  parent_id text,
  position integer not null default 100,
  primary key (owner_id, mode, topic_id),
  foreign key (owner_id, topic_id) references technology_map.topics(owner_id, id),
  foreign key (owner_id, mode, parent_id) references technology_map.placements(owner_id, mode, topic_id),
  check ((topic_id = 'software-engineering') = (parent_id is null)),
  check (topic_id <> parent_id)
);
create index placements_children on technology_map.placements (owner_id, mode, parent_id, position, topic_id);

create table technology_map.dependencies (
  owner_id text not null,
  source_id text not null,
  target_id text not null,
  primary key (owner_id, source_id, target_id),
  foreign key (owner_id, source_id) references technology_map.topics(owner_id, id),
  foreign key (owner_id, target_id) references technology_map.topics(owner_id, id),
  check (source_id <> target_id)
);
create index dependencies_target on technology_map.dependencies (owner_id, target_id);

create table technology_map.notes (
  owner_id text not null,
  topic_id text not null,
  body text not null check (char_length(body) <= 80000),
  revision integer not null default 0 check (revision >= 0),
  updated_at timestamptz not null default now(),
  primary key (owner_id, topic_id),
  foreign key (owner_id, topic_id) references technology_map.topics(owner_id, id)
);

alter table technology_map.catalogs enable row level security;
alter table technology_map.topics enable row level security;
alter table technology_map.placements enable row level security;
alter table technology_map.dependencies enable row level security;
alter table technology_map.notes enable row level security;
revoke all on all tables in schema technology_map from public, anon, authenticated;
grant select, insert on all tables in schema technology_map to service_role;
grant update on technology_map.notes to service_role;
-- The row lock used for note writes requires UPDATE permission on at least one topic column.
grant update (id) on technology_map.topics to service_role;

create function public.tm_has_catalog(p_owner text)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (select 1 from technology_map.catalogs where owner_id = p_owner)
$$;

create function public.tm_read_catalog(p_owner text)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'topics', coalesce((select jsonb_agg(to_jsonb(t) - 'owner_id') from technology_map.topics t where owner_id = p_owner), '[]'),
    'placements', coalesce((select jsonb_agg(to_jsonb(p) - 'owner_id') from technology_map.placements p where owner_id = p_owner), '[]'),
    'dependencies', coalesce((select jsonb_agg(to_jsonb(d) - 'owner_id') from technology_map.dependencies d where owner_id = p_owner), '[]')
  ) where public.tm_has_catalog(p_owner)
$$;

create function public.tm_import_catalog(p_owner text, p_catalog jsonb)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  -- The marker is committed with the whole catalog. A competing import waits for it.
  insert into technology_map.catalogs(owner_id) values (p_owner) on conflict do nothing;
  if not found then return false; end if;

  insert into technology_map.topics (owner_id, id, name, normalized_name, description, resources)
  select p_owner, r.id, r.name, r.normalized_name, r.description, r.resources
  from jsonb_to_recordset(p_catalog->'topics')
    as r(id text, name text, normalized_name text, description text, resources jsonb);

  insert into technology_map.placements (owner_id, mode, topic_id, parent_id, position)
  select p_owner, r.mode, r.topic_id, r.parent_id, r.position
  from jsonb_to_recordset(p_catalog->'placements') as r(mode text, topic_id text, parent_id text, position integer);

  insert into technology_map.dependencies (owner_id, source_id, target_id)
  select p_owner, r.source_id, r.target_id
  from jsonb_to_recordset(p_catalog->'dependencies') as r(source_id text, target_id text);

  insert into technology_map.notes (owner_id, topic_id, body)
  select p_owner, r.topic_id, r.body from jsonb_to_recordset(p_catalog->'notes') as r(topic_id text, body text);

  if (select count(*) from technology_map.placements where owner_id = p_owner and parent_id is null) <> 2 then
    raise exception 'Both map roots are required';
  end if;
  if exists (
    select from technology_map.topics t where t.owner_id = p_owner
    and not exists (select from technology_map.placements p where p.owner_id = t.owner_id and p.topic_id = t.id)
  ) then
    raise exception 'Every topic must have a placement';
  end if;
  return true;
end
$$;

create function public.tm_add_topic(
  p_owner text, p_mode text, p_parent text, p_id text, p_name text, p_key text, p_description text, p_resources jsonb
)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  selected_mode text;
  existing_id text;
begin
  -- Serialize creation within one owner so concurrent requests can return the same topic.
  perform pg_advisory_xact_lock(hashtextextended(p_owner, 0));
  select mode into selected_mode from technology_map.placements
    where owner_id = p_owner and topic_id = p_parent and (p_mode is null or mode = p_mode)
    order by (mode = 'theory') desc limit 1;
  if not found then return null; end if;

  select t.id into existing_id
  from technology_map.placements p join technology_map.topics t on (t.owner_id, t.id) = (p.owner_id, p.topic_id)
  where p.owner_id = p_owner and p.mode = selected_mode and p.parent_id = p_parent and t.normalized_name = p_key
  order by p.position, t.id limit 1;
  if found then return jsonb_build_object('id', existing_id, 'mode', selected_mode, 'created', false); end if;

  insert into technology_map.topics (owner_id, id, name, normalized_name, description, resources)
  values (p_owner, p_id, p_name, p_key, p_description, p_resources);
  insert into technology_map.placements (owner_id, mode, topic_id, parent_id)
  values (p_owner, selected_mode, p_id, p_parent);
  return jsonb_build_object('id', p_id, 'mode', selected_mode, 'created', true);
end
$$;

create function public.tm_add_dependency(p_owner text, p_source text, p_target text)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  source_name text;
  target_name text;
  inserted boolean;
begin
  select name into source_name from technology_map.topics where owner_id = p_owner and id = p_source;
  select name into target_name from technology_map.topics where owner_id = p_owner and id = p_target;
  if source_name is null or target_name is null then return null; end if;
  insert into technology_map.dependencies (owner_id, source_id, target_id)
  values (p_owner, p_source, p_target) on conflict do nothing;
  inserted := found;
  return jsonb_build_object(
    'source', jsonb_build_object('id', p_source, 'name', source_name),
    'target', jsonb_build_object('id', p_target, 'name', target_name),
    'created', inserted
  );
end
$$;

create function public.tm_read_note(p_owner text, p_topic text)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('topicId', t.id, 'body', coalesce(n.body, ''), 'revision', coalesce(n.revision, 0), 'updatedAt', n.updated_at)
  from technology_map.topics t left join technology_map.notes n on (n.owner_id, n.topic_id) = (t.owner_id, t.id)
  where t.owner_id = p_owner and t.id = p_topic
$$;

create function public.tm_save_note(p_owner text, p_topic text, p_body text, p_revision integer)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  current_note jsonb;
  saved technology_map.notes;
begin
  -- Lock the topic even when it has no note, so its first two writes also conflict safely.
  perform 1 from technology_map.topics where owner_id = p_owner and id = p_topic for update;
  if not found then return null; end if;
  current_note := public.tm_read_note(p_owner, p_topic);
  if (current_note->>'revision')::integer <> p_revision then
    return jsonb_build_object('conflict', true, 'note', current_note);
  end if;
  insert into technology_map.notes (owner_id, topic_id, body, revision)
  values (p_owner, p_topic, p_body, p_revision + 1)
  on conflict (owner_id, topic_id) do update
    set body = excluded.body, revision = excluded.revision, updated_at = now()
  returning * into saved;
  return jsonb_build_object('conflict', false,
    'note', jsonb_build_object('topicId', p_topic, 'body', saved.body, 'revision', saved.revision, 'updatedAt', saved.updated_at));
end
$$;

revoke all on function
  public.tm_has_catalog(text), public.tm_read_catalog(text), public.tm_import_catalog(text,jsonb),
  public.tm_add_topic(text,text,text,text,text,text,text,jsonb), public.tm_add_dependency(text,text,text),
  public.tm_read_note(text,text), public.tm_save_note(text,text,text,integer)
  from public, anon, authenticated;
grant execute on function
  public.tm_has_catalog(text), public.tm_read_catalog(text), public.tm_import_catalog(text,jsonb),
  public.tm_add_topic(text,text,text,text,text,text,text,jsonb), public.tm_add_dependency(text,text,text),
  public.tm_read_note(text,text), public.tm_save_note(text,text,text,integer)
  to service_role;
