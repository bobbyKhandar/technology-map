create index if not exists placements_topic_modes
  on technology_map.placements (owner_id, topic_id, mode);

create function technology_map.topic_for(p_owner text, p_id text, p_preferred text)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'id', topic.id, 'name', topic.name, 'description', topic.description, 'resources', topic.resources,
    'parentId', placement.parent_id, 'mode', placement.mode,
    'modes', (select jsonb_agg(mode order by (mode = 'theory') desc)
              from technology_map.placements where owner_id = p_owner and topic_id = p_id),
    'hasChildren', exists(select 1 from technology_map.placements
       where owner_id = p_owner and mode = placement.mode and parent_id = p_id)
  )
  from technology_map.topics topic
  join technology_map.placements placement on (placement.owner_id, placement.topic_id) = (topic.owner_id, topic.id)
  where topic.owner_id = p_owner and topic.id = p_id
  order by (placement.mode = p_preferred) desc nulls last, (placement.mode = 'theory') desc
  limit 1
$$;

create function technology_map.topic_path(p_owner text, p_id text, p_mode text)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with recursive path as (
    select topic_id, parent_id, 0 as depth from technology_map.placements
      where owner_id = p_owner and topic_id = p_id and mode = p_mode
    union all
    select p.topic_id, p.parent_id, path.depth + 1
      from path join technology_map.placements p
        on p.owner_id = p_owner and p.topic_id = path.parent_id and p.mode = p_mode
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', t.id, 'name', t.name, 'mode', p_mode,
    'modes', (select jsonb_agg(mode order by (mode = 'theory') desc)
              from technology_map.placements where owner_id = p_owner and topic_id = t.id)
  ) order by path.depth desc), '[]')
  from path join technology_map.topics t on t.owner_id = p_owner and t.id = path.topic_id
$$;

create function technology_map.branch_for(p_owner text, p_id text, p_preferred text, p_levels bigint, p_preview integer)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with recursive root as materialized (
    select t as topic, t->>'mode' as mode from technology_map.topic_for(p_owner, p_id, p_preferred) t
    where t is not null
  ), walk as (
    select p_id as id, 0 as depth
    from root
    union all
    select child.topic_id, walk.depth + 1
    from walk cross join root
    cross join lateral (
      select p.topic_id from technology_map.placements p
      join technology_map.topics t on (t.owner_id, t.id) = (p.owner_id, p.topic_id)
      where p.owner_id = p_owner and p.mode = root.mode and p.parent_id = walk.id
      order by p.position, t.normalized_name, t.id
      limit case when walk.depth > 0 then p_preview end
    ) child
    where p_levels = -1 or walk.depth < p_levels
  ), visible as materialized (
    select t.id, walk.depth, p.position, t.normalized_name, technology_map.topic_for(p_owner, t.id, root.mode) as topic
    from walk cross join root
    join technology_map.placements p on p.owner_id = p_owner and p.mode = root.mode
    join technology_map.topics t on (t.owner_id, t.id) = (p.owner_id, p.topic_id)
    where p.topic_id = walk.id and walk.depth > 0
  )
  select jsonb_build_object(
    'focus', root.topic, 'mode', root.mode, 'breadcrumbs', technology_map.topic_path(p_owner, p_id, root.mode),
    'children', coalesce((select jsonb_agg(topic order by position, normalized_name, id) from visible where depth = 1), '[]'),
    'descendants', coalesce((select jsonb_agg(topic || jsonb_build_object('depth', depth)
      order by depth, position, normalized_name, id) from visible where depth > 1), '[]'),
    'dependencies', coalesce((
      select jsonb_agg(t order by lower(t->>'name'), t->>'id') from technology_map.dependencies d
      cross join lateral technology_map.topic_for(p_owner, d.target_id, root.mode) t
      where d.owner_id = p_owner and d.source_id = p_id
    ), '[]'),
    'dependents', coalesce((
      select jsonb_agg(t order by lower(t->>'name'), t->>'id') from technology_map.dependencies d
      cross join lateral technology_map.topic_for(p_owner, d.source_id, root.mode) t
      where d.owner_id = p_owner and d.target_id = p_id
    ), '[]'),
    'visibleDependencies', coalesce((
      select jsonb_agg(jsonb_build_object('sourceId', d.source_id, 'targetId', d.target_id) order by d.source_id, d.target_id)
      from technology_map.dependencies d join walk source on source.id = d.source_id join walk target on target.id = d.target_id
      where d.owner_id = p_owner
    ), '[]')
  ) from root
$$;

create function public.tm_read_view(p_owner text, p_id text, p_mode text, p_levels bigint, p_preview integer, p_note text, p_note_view boolean)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with branch as materialized (
    select technology_map.branch_for(p_owner, p_id, p_mode, p_levels, p_preview) as graph
    where public.tm_has_catalog(p_owner)
  ), target as (
    select graph, case when p_note_view and graph is not null
      then coalesce(p_note, case when p_id <> 'software-engineering' and graph->'focus'->>'hasChildren' = 'false' then p_id end)
    end as id from branch
  )
  select jsonb_build_object(
    'graph', graph,
    'details', case when id is not null and id <> p_id then technology_map.branch_for(p_owner, id, graph->>'mode', 1, null) end,
    'note', case when id is not null then public.tm_read_note(p_owner, id) end
  ) from target
$$;

create function public.tm_search_map(p_owner text, p_query text, p_mode text)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with matches as materialized (
    select t.id, t.normalized_name from technology_map.topics t
    where owner_id = p_owner and strpos(t.normalized_name, p_query) > 0
    order by (t.normalized_name = p_query) desc, char_length(t.normalized_name), t.normalized_name, t.id
    limit 25
  )
  select jsonb_build_object('matches', coalesce((
    select jsonb_agg(t || jsonb_build_object('path', (
      select jsonb_agg(item->'name' order by position)
      from jsonb_array_elements(technology_map.topic_path(p_owner, matches.id, t->>'mode'))
           with ordinality path(item, position)
    )) order by (matches.normalized_name = p_query) desc, char_length(matches.normalized_name), matches.normalized_name, matches.id)
    from matches cross join lateral technology_map.topic_for(p_owner, matches.id, p_mode) t
  ), '[]')) where public.tm_has_catalog(p_owner)
$$;

revoke all on function technology_map.topic_for(text,text,text),
  technology_map.topic_path(text,text,text), technology_map.branch_for(text,text,text,bigint,integer),
  public.tm_read_view(text,text,text,bigint,integer,text,boolean), public.tm_search_map(text,text,text)
  from public, anon, authenticated;
grant execute on function technology_map.topic_for(text,text,text),
  technology_map.topic_path(text,text,text), technology_map.branch_for(text,text,text,bigint,integer),
  public.tm_read_view(text,text,text,bigint,integer,text,boolean), public.tm_search_map(text,text,text)
  to service_role;
