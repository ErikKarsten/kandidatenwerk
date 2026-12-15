-- Paket 134b: kandidat_dubletten schneller (auf Live ~90 ms statt ~15 ms).
-- Mit den Zugriffsregeln (security invoker) durfte Postgres die Indizes auf E-Mail und
-- Telefon nicht nutzen: lower()/trim()/norm_phone() gelten nicht als "leakproof" und
-- werden daher erst nach den Regeln geprüft - also für jeden Kandidaten einzeln.
-- Jetzt security definer mit derselben Sichtbarkeit von Hand: nur fürs Team
-- (current_user_is_staff) und nur Kandidaten aus rls_team_candidate_ids() - das sind genau
-- die Kandidaten, die die Regeln dem Team zeigen (inkl. Active-Sourcing-Einschränkung).

create or replace function public.kandidat_dubletten(p_ids uuid[])
returns table (
  candidate_id uuid,
  other_id uuid,
  other_name text,
  gleich text[],
  other_status text,
  other_created_at timestamptz,
  kampagne text,
  kampagne_kunde text,
  kundenmarke boolean,
  zuordnungen text[]
)
language sql stable security definer
set search_path = public
as $$
  with basis as (
    select c.id, lower(trim(c.email)) as mail, public.norm_phone(c.phone) as tel
    from public.candidates c
    where c.id = any(p_ids)
      and (select public.current_user_is_staff())
      and c.id in (select public.rls_team_candidate_ids())
      and not c.is_demo
      and not (coalesce(c.tags, '{}') @> array['Musterdatensatz'])
  ),
  treffer as (
    select b.id as cid, o.id as oid, 'E-Mail'::text as art
    from basis b
    join public.candidates o on lower(trim(o.email)) = b.mail and o.email is not null
    where b.mail is not null and b.mail <> '' and o.id <> b.id
    union all
    select b.id, o.id, 'Telefon'
    from basis b
    join public.candidates o on public.norm_phone(o.phone) = b.tel and o.phone is not null
    where b.tel is not null and o.id <> b.id
  ),
  paare as (
    select cid, oid, array_agg(distinct art order by art) as gleich
    from treffer
    group by cid, oid
  )
  select
    p.cid,
    o.id,
    trim(coalesce(o.first_name, '') || ' ' || coalesce(o.last_name, '')),
    p.gleich,
    o.status,
    o.created_at,
    ca.title,
    cl.name,
    coalesce(cl.campaign_via_client_brand, false),
    coalesce(
      (select array_agg(distinct k.name order by k.name)
       from public.client_assignments a
       join public.clients k on k.id = a.client_id
       where a.candidate_id = o.id and a.removed_at is null),
      '{}'
    )
  from paare p
  join public.candidates o on o.id = p.oid
  left join public.campaigns ca on ca.id = o.campaign_id
  left join public.clients cl on cl.id = coalesce(ca.client_id, o.client_id)
  where o.id in (select public.rls_team_candidate_ids())
    and not o.is_demo
    and not (coalesce(o.tags, '{}') @> array['Musterdatensatz'])
  order by p.cid, o.created_at
$$;

revoke all on function public.kandidat_dubletten(uuid[]) from public, anon;
grant execute on function public.kandidat_dubletten(uuid[]) to authenticated, service_role;
