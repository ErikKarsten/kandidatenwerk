-- Paket 129: Rollen im Team (Vertrieb, Key Account Manager, Recruiter, Backoffice).
-- Zusätzlich zu Rechten (Admin/Mitarbeiter) und Team. Mehrere Rollen pro Person möglich.
-- Die Auswahl „Key Account Manager“ beim Kunden zeigt nur Personen mit dieser Rolle.

alter table public.profiles
  add column if not exists rollen text[] not null default '{}';

alter table public.profiles drop constraint if exists profiles_rollen_check;
alter table public.profiles
  add constraint profiles_rollen_check
  check (rollen <@ array['vertrieb','key_account_manager','recruiter','backoffice']::text[]);

-- Startbelegung: wer heute schon Key Account Manager eines Kunden ist, bekommt die Rolle;
-- Team Vertrieb -> Vertrieb, Sales Recruiting -> Recruiter.
update public.profiles p set rollen = array(
  select distinct r from unnest(
    p.rollen
    || case when exists (select 1 from public.clients c where c.key_account_manager_id = p.id) then array['key_account_manager'] else array[]::text[] end
    || case when p.team = 'vertrieb' then array['vertrieb'] else array[]::text[] end
    || case when p.team in ('sales_recruiting','sales_recruiting_active_sourcing') then array['recruiter'] else array[]::text[] end
  ) r order by r
)
where p.role in ('agency_admin','agency_member');

notify pgrst, 'reload schema';
