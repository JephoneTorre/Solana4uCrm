-- Keep the existing client ID column and extend the configured intake format.
update public.crm_settings set isb_pattern='('||isb_pattern||')|ASB-[0-9]+'
where 'ASB-0' !~ ('^('||isb_pattern||')$');

create or replace function public.canonical_asb_id(value text) returns text
language sql immutable set search_path=pg_catalog,public as $$
  select case when btrim(value) ~* '^ASB[-_][0-9]+$' then upper(replace(btrim(value),'_','-')) else value end
$$;
revoke execute on function public.canonical_asb_id(text) from public,anon,authenticated;

create or replace function public.crm_write(op text,p jsonb) returns uuid
language plpgsql security definer set search_path=pg_catalog,public as $$
declare current_stage public.lead_stage;
begin
  if op='inquiry' and p ? 'isb' then
    p := p||jsonb_build_object('isb',public.canonical_asb_id(p->>'isb'));
  elsif op='client' then
    select stage into current_stage from public.clients where id=(p->>'id')::uuid for update;
    if not found then raise exception 'Client unavailable'; end if;
    p := p||jsonb_build_object('stage',current_stage);
  end if;
  return public.crm_write_before_project_workflow(op,p);
end $$;

create or replace function public.directory_isb(details jsonb, pattern text) returns text
language sql immutable set search_path=pg_catalog,public as $$
  with settings as (select coalesce(pattern,'(ISB|ASB)[-_][0-9]+') as format),
  candidates as (
    select match[1] as value
    from regexp_matches(details->>'title',
      '(?<![[:alnum:]])(ISB_[0-9]+(?=_)|ASB[-_][0-9]+(?=_|[^[:alnum:]_-]|$))', 'gi') match
    union all
    select match[1]
    from settings, regexp_matches(details->>'title',
      '(?<![[:alnum:]_])('||format||')(?![[:alnum:]_-])', 'gi') match
    where match[1] ~ '[[:alpha:]]'
    union all
    select match[1]
    from settings, regexp_matches(details->>'title',
      '\m(?:ISB|ASB)(?:[[:space:]]+(?:no[.]?|number))?[[:space:]:#-]+([[:alnum:]][[:alnum:]_-]*)', 'gi') match
    where public.canonical_asb_id(match[1]) ~* ('^('||format||')$')
  ), valid as (
    select public.canonical_asb_id(value) as value
    from candidates where length(value) between 1 and 64 and value ~ '[[:digit:]]'
  ), configured as (
    select public.canonical_asb_id(details->>'directory_isb') as value
  )
  select case when details ? 'directory_isb' then
    case when jsonb_typeof(details->'directory_isb')='string'
      and configured.value ~* ('^('||settings.format||')$')
      and configured.value ~ '[[:digit:]]' then configured.value else '' end
    else (select case count(distinct lower(value)) when 0 then null when 1 then min(value) else '' end from valid) end
  from configured cross join settings
$$;

create or replace function public.directory_title_name(details jsonb, isb text) returns text
language sql immutable set search_path=pg_catalog,public as $$
  select min(name) from (
    select btrim(case when match[1] ~* '^ASB[-_]' then split_part(match[2],'**',1) else match[2] end, E' *\t\r\n') as name
    from regexp_matches(details->>'title', '(?<![[:alnum:]])((?:ISB_|ASB[-_])[0-9]+)_([^_\r\n]+)', 'gi') match
    where lower(public.canonical_asb_id(match[1]))=lower(public.canonical_asb_id(isb))
  ) candidates
  where name ~ '[[:alpha:]]' and length(name)<=200
  having count(distinct lower(name))=1
$$;

create or replace function public.field_isb_key(isb text) returns text
language sql immutable set search_path=pg_catalog,public as $$
  select regexp_replace(lower(trim(isb)),'^(isb|asb)[ _-]+([0-9]+)$','\1-\2')
$$;

notify pgrst, 'reload schema';
