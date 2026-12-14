-- Paket 128 (14.12.2026): Zwischenschritt vor der Weitergabe an die Kanzlei.
-- Wird ein Kandidat einer Kanzlei zugeordnet (Matching, Kandidatenseite, Claude), ruft erst
-- jemand aus dem Team ihn an und stellt ihm die Kanzlei vor. Solange steht die Zuordnung auf
-- "vorstellen" (Vorstellung offen). Sagt der Kandidat ab, bleibt sie intern als
-- "nicht_vermittelt" (Wollte nicht vermittelt werden) sichtbar. Beide Status sieht die
-- Kanzlei im Portal nicht. Eigene Bewerbungen über die Kampagne der Kanzlei gehen wie
-- bisher sofort an die Kanzlei.

-- 1) Neue Status der Zuordnung, Zähler für Anrufversuche.
alter table public.client_assignments drop constraint if exists client_assignments_status_check;
alter table public.client_assignments
  add constraint client_assignments_status_check
  check (status in ('inbox', 'vq', 'vqk', 'kontakt', 'vg', 'ja', 'nein', 'abgesagt', 'vorstellen', 'nicht_vermittelt'));

alter table public.client_assignments
  add column if not exists vorstellung_versuche integer not null default 0;
comment on column public.client_assignments.vorstellung_versuche is
  'Paket 128: Anzahl "nicht erreicht" beim Vorstellungsanruf vor der Weitergabe an die Kanzlei.';

-- 2) Wer die Kandidaten anruft (Einstellungen). Leer: die Person, die zuordnet.
alter table public.agency_settings
  add column if not exists vorstellung_zustaendig_id uuid references public.profiles(id) on delete set null;
comment on column public.agency_settings.vorstellung_zustaendig_id is
  'Paket 128: Bekommt die Aufgabe, zugeordnete Kandidaten anzurufen und ihnen die Kanzlei vorzustellen. Leer: wer zuordnet.';

-- Live: Christina Hohler (Wunsch Noah, 14.12.2026). Auf Staging gibt es das Profil nicht.
update public.agency_settings
set vorstellung_zustaendig_id = '9edecffe-0c13-4734-9c42-96da7158ed62'
where vorstellung_zustaendig_id is null
  and exists (select 1 from public.profiles where id = '9edecffe-0c13-4734-9c42-96da7158ed62');

-- 3) Portal: Zuordnungen in diesen Status sind für die Kanzlei unsichtbar - auch der
--    Kandidat selbst, seine Dateien und Notizen, solange keine andere Zuordnung besteht.
drop policy if exists "Kunde sieht eigene Zuordnungen (nur lesend)" on public.client_assignments;
create policy "Kunde sieht eigene Zuordnungen (nur lesend)"
on public.client_assignments
for select
to authenticated
using (
  removed_at is null
  and status not in ('vorstellen', 'nicht_vermittelt')
  and client_id = (select profiles.client_id from public.profiles where profiles.id = (select auth.uid()))
);

drop policy if exists "Kunde aendert Status der eigenen aktiven Zuordnung" on public.client_assignments;
create policy "Kunde aendert Status der eigenen aktiven Zuordnung"
on public.client_assignments
for update
to authenticated
using (
  removed_at is null
  and status not in ('vorstellen', 'nicht_vermittelt')
  and client_id = (select profiles.client_id from public.profiles where profiles.id = (select auth.uid()))
)
with check (
  removed_at is null
  and client_id = (select profiles.client_id from public.profiles where profiles.id = (select auth.uid()))
  and status in ('kontakt', 'vg', 'ja', 'nein', 'abgesagt')
);

drop policy if exists "Kunde sieht zugeordnete Kandidaten (nur lesend)" on public.candidates;
create policy "Kunde sieht zugeordnete Kandidaten (nur lesend)"
on public.candidates
for select
to authenticated
using (
  id in (
    select client_assignments.candidate_id from public.client_assignments
    where client_assignments.removed_at is null
      and client_assignments.status not in ('vorstellen', 'nicht_vermittelt')
      and client_assignments.client_id = (select profiles.client_id from public.profiles where profiles.id = (select auth.uid()))
  )
);

drop policy if exists "Kunde liest Dateien zugeordneter Kandidaten" on public.candidate_files;
create policy "Kunde liest Dateien zugeordneter Kandidaten"
on public.candidate_files
for select
to authenticated
using (
  candidate_id in (
    select client_assignments.candidate_id from public.client_assignments
    where client_assignments.removed_at is null
      and client_assignments.status not in ('vorstellen', 'nicht_vermittelt')
      and client_assignments.client_id = (select profiles.client_id from public.profiles where profiles.id = (select auth.uid()))
  )
);

drop policy if exists "Kunde liest Storage-Dateien zugeordneter Kandidaten" on storage.objects;
create policy "Kunde liest Storage-Dateien zugeordneter Kandidaten"
on storage.objects
for select
to authenticated
using (
  bucket_id = 'candidate-files'
  and name ~ '^[0-9a-fA-F-]{36}/'
  and (split_part(name, '/', 1))::uuid in (
    select client_assignments.candidate_id from public.client_assignments
    where client_assignments.removed_at is null
      and client_assignments.status not in ('vorstellen', 'nicht_vermittelt')
      and client_assignments.client_id = (select profiles.client_id from public.profiles where profiles.id = (select auth.uid()))
  )
);

drop policy if exists "Kunde liest/schreibt eigene Notizen" on public.client_assignment_notes;
create policy "Kunde liest/schreibt eigene Notizen"
on public.client_assignment_notes
for all
to authenticated
using (
  client_assignment_id in (
    select ca.id from public.client_assignments ca
    where ca.status not in ('vorstellen', 'nicht_vermittelt')
      and ca.client_id = (select profiles.client_id from public.profiles where profiles.id = (select auth.uid()))
  )
);

-- 4) "An Kanzleien weitergeleitet" zählt erst, wenn die Kanzlei den Kandidaten bekommt.
create or replace function public.count_distinct_forwarded_candidates(p_client_id uuid default null)
returns integer
language sql
stable
set search_path to 'public'
as $function$
  select count(distinct ca.candidate_id)::integer
  from client_assignments ca
  join candidates cand on cand.id = ca.candidate_id
  where (p_client_id is null or ca.client_id = p_client_id)
    and not cand.is_demo
    and ca.status not in ('vorstellen', 'nicht_vermittelt')
$function$;

NOTIFY pgrst, 'reload schema';
