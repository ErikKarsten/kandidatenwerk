-- Paket 134: Warnung bei Mehrfachbewerbung.
-- Bewirbt sich jemand über eine zweite Kampagne (z. B. direkt bei einem Markenkunden und
-- zusätzlich über Kanzleistelle24), legt der Lead-Import bewusst einen eigenen Eintrag an
-- (Paket 122). Damit das Team das sofort sieht, findet kandidat_dubletten() zu einer Liste
-- von Kandidaten alle anderen Einträge mit derselben E-Mail oder Telefonnummer - samt
-- Kampagne und Kunde, auch wenn dieser Eintrag in "Alle Kandidaten" ausgeblendet ist.

-- Telefonnummer vergleichbar machen: nur Ziffern, 0049/0 -> 49. Zu kurze Nummern zählen nicht.
create or replace function public.norm_phone(p text)
returns text
language sql immutable parallel safe
set search_path = ''
as $$
  select case
    when length(d) < 8 then null
    when d like '00%' then substr(d, 3)
    when d like '0%' then '49' || substr(d, 2)
    else d
  end
  from (select regexp_replace(coalesce(p, ''), '\D', '', 'g') as d) x
$$;

create index if not exists candidates_email_norm_idx on public.candidates (lower(trim(email))) where email is not null;
create index if not exists candidates_phone_norm_idx on public.candidates (public.norm_phone(phone)) where phone is not null;

-- Läuft mit den Rechten der aufrufenden Person (security invoker): Es erscheinen nur
-- Einträge, die sie ohnehin sehen darf. Musterdatensätze und Beispiel-Leads zählen nie.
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
language sql stable security invoker
set search_path = public
as $$
  with basis as (
    select c.id, lower(trim(c.email)) as mail, public.norm_phone(c.phone) as tel
    from public.candidates c
    where c.id = any(p_ids)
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
  where not o.is_demo
    and not (coalesce(o.tags, '{}') @> array['Musterdatensatz'])
  order by p.cid, o.created_at
$$;

revoke all on function public.kandidat_dubletten(uuid[]) from public, anon;
grant execute on function public.kandidat_dubletten(uuid[]) to authenticated, service_role;

analyze public.candidates;
