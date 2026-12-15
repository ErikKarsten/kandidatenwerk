-- Paket 133 (15.12.2026): Zugriffsregeln (RLS) schneller, Rechte unverändert.
--
-- Befund (Live, 14./15.12.): Ein nachgestellter Aufruf der Kandidatenseite (10 Abfragen
-- gleichzeitig) braucht mit den bisherigen Regeln 150-200 ms Rechenzeit in der Datenbank,
-- beim ersten Aufruf einer Verbindung bis 1,7 s - ohne Regeln 10-16 ms. Grund: Die Regeln
-- sind verschachtelt. "Verlauf sichtbarer Kandidaten" fragt candidates ab, deren Regeln
-- fragen campaigns ab, deren Regeln clients, deren Regeln profiles ... Postgres plant und
-- rechnet dafür bei jeder Abfrage über 100 Teilabfragen (der Plan für "select id from
-- candidates" hatte 335 Zeilen).
--
-- Lösung: Die Fragen "welche Kunden / Kampagnen / Kandidaten darf ich als Team sehen?"
-- und "welche Kandidaten sind meinem Kunden-Login zugeordnet?" beantworten jetzt kleine
-- Hilfsfunktionen (security definer, lesen ohne erneute RLS-Prüfung). Postgres rechnet sie
-- einmal pro Abfrage aus und vergleicht dann nur noch IDs.
--
-- Was die Regeln erlauben, bleibt gleich. Geprüft vor dem Merge: Für alle 299 Live-Logins
-- liefern alte und neue Regeln dieselben Zeilen in allen betroffenen Tabellen (Vergleich
-- der ID-Listen, nur lesend). Zwei Regeln fallen weg, weil eine andere sie vollständig
-- abdeckt:
--   - candidates "Kandidaten aus Lead-Kampagnen der eigenen Agentur" und
--     campaign_automations "... von Lead-Kampagnen ...": die Lead-Kampagnen stecken jetzt
--     in rls_team_campaign_ids(), also in der jeweiligen Hauptregel.
--   - candidate_history "History der eigenen Kandidaten" (Altregel aus der Anfangszeit,
--     ohne Team-Prüfung): fürs Team deckt "Team greift auf Verlauf sichtbarer Kandidaten
--     zu" sie ab, Kunden-Logins haben keine agency_id und bekamen darüber nie Zeilen. Das
--     Portal liest den Verlauf ohnehin serverseitig (Paket 129).
--
-- Die Funktionen geben nur IDs zurück, die der Aufrufer über die Regeln ohnehin sehen darf
-- (Team: nur mit Team-Rolle; Kunde: nur die eigenen Zuordnungen). Für anon gesperrt.

-- ── Hilfsfunktionen ─────────────────────────────────────────────────────────────

create or replace function public.current_user_client_id()
returns uuid
language sql stable security definer
set search_path = public
as $$
  select client_id from public.profiles where id = auth.uid()
$$;

-- Kunden der eigenen Agentur - nur für Team-Logins (role <> 'client'), sonst leer.
create or replace function public.rls_team_client_ids()
returns setof uuid
language sql stable security definer
set search_path = public
as $$
  select c.id
  from public.clients c
  where c.agency_id = (
    select p.agency_id from public.profiles p
    where p.id = auth.uid() and p.role <> 'client'
  )
$$;

-- Kampagnen, die das Team sieht: Kampagnen der eigenen Kunden plus Lead-Kampagnen der
-- eigenen Agentur (entspricht den Regeln "Campaigns der eigenen Agentur" und "Team
-- verwaltet Lead-Kampagnen der eigenen Agentur").
create or replace function public.rls_team_campaign_ids()
returns setof uuid
language sql stable security definer
set search_path = public
as $$
  with ich as (
    select p.agency_id from public.profiles p
    where p.id = auth.uid() and p.role <> 'client'
  )
  select k.id
  from public.campaigns k, ich
  where k.client_id in (select c.id from public.clients c where c.agency_id = ich.agency_id)
     or (k.kind = 'lead' and k.agency_id = ich.agency_id)
$$;

-- Kandidaten, die das Team sieht - dieselbe Logik wie die Regeln auf candidates
-- ("Candidates der eigenen Agentur" + Lead-Kampagnen) inklusive der Active-Sourcing-Sperre
-- (current_user_sees_active_sourcing: Admin oder Team sales_recruiting_active_sourcing).
create or replace function public.rls_team_candidate_ids()
returns setof uuid
language sql stable security definer
set search_path = public
as $$
  with ich as (
    select p.agency_id,
           coalesce(p.role = 'agency_admin' or p.team = 'sales_recruiting_active_sourcing', false) as sieht_as
    from public.profiles p
    where p.id = auth.uid() and p.role <> 'client'
  )
  select k.id
  from public.candidates k, ich
  where (
          k.campaign_id in (select public.rls_team_campaign_ids())
       or k.client_id in (select public.rls_team_client_ids())
       or (k.campaign_id is null and k.client_id is null and ich.agency_id is not null)
        )
    and (k.source is distinct from 'active_sourcing' or ich.sieht_as)
$$;

-- Kandidaten, die einem Kunden-Login zugeordnet sind (aktiv, ohne "vorstellen" /
-- "nicht_vermittelt") - wie bisher in den Kunden-Regeln ausgeschrieben.
create or replace function public.rls_kunde_candidate_ids()
returns setof uuid
language sql stable security definer
set search_path = public
as $$
  select a.candidate_id
  from public.client_assignments a
  where a.removed_at is null
    and a.status <> all (array['vorstellen', 'nicht_vermittelt'])
    and a.client_id = (select p.client_id from public.profiles p where p.id = auth.uid())
$$;

revoke all on function public.current_user_client_id() from public, anon;
revoke all on function public.rls_team_client_ids() from public, anon;
revoke all on function public.rls_team_campaign_ids() from public, anon;
revoke all on function public.rls_team_candidate_ids() from public, anon;
revoke all on function public.rls_kunde_candidate_ids() from public, anon;
grant execute on function public.current_user_client_id() to authenticated, service_role;
grant execute on function public.rls_team_client_ids() to authenticated, service_role;
grant execute on function public.rls_team_campaign_ids() to authenticated, service_role;
grant execute on function public.rls_team_candidate_ids() to authenticated, service_role;
grant execute on function public.rls_kunde_candidate_ids() to authenticated, service_role;

-- ── clients ─────────────────────────────────────────────────────────────────────

alter policy "Clients der eigenen Agentur" on public.clients
  using ((agency_id = (select public.current_user_agency_id())) and (select public.current_user_is_staff()))
  with check ((agency_id = (select public.current_user_agency_id())) and (select public.current_user_is_staff()));

alter policy "Kunde sieht eigenen Kundendatensatz" on public.clients
  using (id = (select public.current_user_client_id()));

-- ── campaigns ───────────────────────────────────────────────────────────────────

alter policy "Campaigns der eigenen Agentur" on public.campaigns
  using ((client_id in (select public.rls_team_client_ids())) and (select public.current_user_is_staff()));

alter policy "Kunde sieht Kampagnen des eigenen Kunden (nur lesend)" on public.campaigns
  using (client_id = (select public.current_user_client_id()));

alter policy "Team verwaltet Lead-Kampagnen der eigenen Agentur" on public.campaigns
  using ((kind = 'lead') and (agency_id = (select public.current_user_agency_id())) and (select public.current_user_is_staff()))
  with check ((kind = 'lead') and (agency_id = (select public.current_user_agency_id())) and (select public.current_user_is_staff()));

-- ── candidates ──────────────────────────────────────────────────────────────────

alter policy "Candidates der eigenen Agentur" on public.candidates
  using (
    (select public.current_user_is_staff())
    and (
         campaign_id in (select public.rls_team_campaign_ids())
      or client_id in (select public.rls_team_client_ids())
      or (campaign_id is null and client_id is null and (select public.current_user_agency_id()) is not null)
    )
  );

drop policy if exists "Kandidaten aus Lead-Kampagnen der eigenen Agentur" on public.candidates;

alter policy "Kunde sieht zugeordnete Kandidaten (nur lesend)" on public.candidates
  using (id in (select public.rls_kunde_candidate_ids()));

-- "Active Sourcing nur fuer Team und Admins" (restriktiv) bleibt unverändert.

-- ── Tabellen, die an Kandidaten hängen ──────────────────────────────────────────

drop policy if exists "History der eigenen Kandidaten" on public.candidate_history;

alter policy "Team greift auf Verlauf sichtbarer Kandidaten zu" on public.candidate_history
  using ((select public.current_user_is_staff()) and candidate_id in (select public.rls_team_candidate_ids()))
  with check ((select public.current_user_is_staff()) and candidate_id in (select public.rls_team_candidate_ids()));

alter policy "Team greift auf Dateien sichtbarer Kandidaten zu" on public.candidate_files
  using ((select public.current_user_is_staff()) and candidate_id in (select public.rls_team_candidate_ids()))
  with check ((select public.current_user_is_staff()) and candidate_id in (select public.rls_team_candidate_ids()));

alter policy "Kunde liest Dateien zugeordneter Kandidaten" on public.candidate_files
  using (candidate_id in (select public.rls_kunde_candidate_ids()));

-- ── Tabellen, die an Kampagnen hängen ───────────────────────────────────────────

alter policy "Team liest Werbegebiete sichtbarer Kampagnen" on public.campaign_ad_areas
  using ((campaign_id in (select public.rls_team_campaign_ids())) and (select public.current_user_is_staff()));

alter policy "Team verwaltet Automatisierungen der eigenen Agentur" on public.campaign_automations
  using ((campaign_id in (select public.rls_team_campaign_ids())) and (select public.current_user_is_staff()))
  with check ((campaign_id in (select public.rls_team_campaign_ids())) and (select public.current_user_is_staff()));

drop policy if exists "Team verwaltet Automatisierungen von Lead-Kampagnen der eigenen" on public.campaign_automations;

-- Nur Kampagnen von Kunden (ohne reine Lead-Kampagnen) - wie bisher.
alter policy "Matches der eigenen Agentur" on public.candidate_campaign_matches
  using (
    (campaign_id in (select k.id from public.campaigns k where k.client_id in (select public.rls_team_client_ids())))
    and (select public.current_user_is_staff())
  );

-- ── Tabellen, die an Kunden hängen ──────────────────────────────────────────────

alter policy "Team greift auf Zuordnungen der eigenen Agentur zu" on public.client_assignments
  using ((client_id in (select public.rls_team_client_ids())) and (select public.current_user_is_staff()))
  with check ((client_id in (select public.rls_team_client_ids())) and (select public.current_user_is_staff()));

alter policy "Kunde sieht eigene Zuordnungen (nur lesend)" on public.client_assignments
  using (
    (removed_at is null)
    and (status <> all (array['vorstellen', 'nicht_vermittelt']))
    and (client_id = (select public.current_user_client_id()))
  );

alter policy "Kunde aendert Status der eigenen aktiven Zuordnung" on public.client_assignments
  using (
    (removed_at is null)
    and (status <> all (array['vorstellen', 'nicht_vermittelt']))
    and (client_id = (select public.current_user_client_id()))
  )
  with check (
    (removed_at is null)
    and (client_id = (select public.current_user_client_id()))
    and (status = any (array['kontakt', 'vg', 'ja', 'nein', 'abgesagt']))
  );

alter policy "Team liest/schreibt Notizen der eigenen Agentur" on public.client_assignment_notes
  using (
    (client_assignment_id in (select ca.id from public.client_assignments ca where ca.client_id in (select public.rls_team_client_ids())))
    and (select public.current_user_is_staff())
  )
  with check (
    (client_assignment_id in (select ca.id from public.client_assignments ca where ca.client_id in (select public.rls_team_client_ids())))
    and (select public.current_user_is_staff())
  );

alter policy "Kunde liest/schreibt eigene Notizen" on public.client_assignment_notes
  using (
    client_assignment_id in (
      select ca.id from public.client_assignments ca
      where (ca.status <> all (array['vorstellen', 'nicht_vermittelt']))
        and (ca.client_id = (select public.current_user_client_id()))
    )
  );

alter policy "Team verwaltet Kontakte der eigenen Agentur" on public.client_contacts
  using ((client_id in (select public.rls_team_client_ids())) and (select public.current_user_is_staff()))
  with check ((client_id in (select public.rls_team_client_ids())) and (select public.current_user_is_staff()));

alter policy "Kunde sieht eigene Kontakte" on public.client_contacts
  using (client_id = (select public.current_user_client_id()));

alter policy "Team verwaltet Dateien der eigenen Agentur" on public.client_files
  using ((client_id in (select public.rls_team_client_ids())) and (select public.current_user_is_staff()))
  with check ((client_id in (select public.rls_team_client_ids())) and (select public.current_user_is_staff()));

alter policy "Kunde liest eigene Dateien" on public.client_files
  using (client_id = (select public.current_user_client_id()));

alter policy "Team verwaltet gesuchte Stellen" on public.client_positions
  using ((select public.current_user_is_staff()) and (client_id in (select public.rls_team_client_ids())))
  with check ((select public.current_user_is_staff()) and (client_id in (select public.rls_team_client_ids())));

alter policy "Team verwaltet Kanzleiprofile" on public.client_profiles
  using ((select public.current_user_is_staff()) and (client_id in (select public.rls_team_client_ids())))
  with check ((select public.current_user_is_staff()) and (client_id in (select public.rls_team_client_ids())));

alter policy "Team liest Kommentare" on public.client_comments
  using ((select public.current_user_is_staff()) and (client_id in (select public.rls_team_client_ids())));

alter policy "Team schreibt eigene Kommentare" on public.client_comments
  with check (
    (select public.current_user_is_staff())
    and (author_id = (select auth.uid()))
    and (client_id in (select public.rls_team_client_ids()))
  );

-- ── ki_anrufe: Funktion stand ohne "(select …)" und lief pro Zeile ───────────────

alter policy "Team liest KI-Anrufe" on public.ki_anrufe
  using ((select public.current_user_is_staff()));

-- ── Storage: Kandidaten-Dateien ─────────────────────────────────────────────────

alter policy "Team greift auf Storage-Dateien sichtbarer Kandidaten zu" on storage.objects
  using (
    (bucket_id = 'candidate-files')
    and (select public.current_user_is_staff())
    and (name ~ '^[0-9a-fA-F-]{36}/')
    and ((split_part(name, '/', 1))::uuid in (select public.rls_team_candidate_ids()))
  )
  with check (
    (bucket_id = 'candidate-files')
    and (select public.current_user_is_staff())
    and (name ~ '^[0-9a-fA-F-]{36}/')
    and ((split_part(name, '/', 1))::uuid in (select public.rls_team_candidate_ids()))
  );

alter policy "Kunde liest Storage-Dateien zugeordneter Kandidaten" on storage.objects
  using (
    (bucket_id = 'candidate-files')
    and (name ~ '^[0-9a-fA-F-]{36}/')
    and ((split_part(name, '/', 1))::uuid in (select public.rls_kunde_candidate_ids()))
  );
