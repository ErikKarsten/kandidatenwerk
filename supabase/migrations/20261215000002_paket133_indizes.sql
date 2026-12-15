-- Paket 133 (15.12.2026): fehlende Indizes nachziehen.
--
-- Heute sind die Tabellen klein (alles liegt im Speicher), der Gewinn ist deshalb
-- moderat - die Indizes verhindern, dass es mit wachsenden Daten wieder langsam wird.
--
-- 1. Verlauf eines Kandidaten wird immer "neueste zuerst" geladen: Index auf
--    (candidate_id, created_at desc) ersetzt den reinen candidate_id-Index.
-- 2. Zuordnungen pro Kandidat (auch entfernte, z. B. Portal-Verlauf, Statistik,
--    Zusammenführen) hatten nur Teil-Indizes.
-- 3. Offene Aufgaben je Person zählt das Dashboard-Layout bei jedem Seitenaufruf.
-- 4. Fremdschlüssel ohne Index: beim Löschen eines Profils / Kunden / Berufsbilds muss
--    Postgres sonst die ganze verweisende Tabelle durchsuchen.

create index if not exists candidate_history_candidate_created_idx
  on public.candidate_history (candidate_id, created_at desc);
drop index if exists public.candidate_history_candidate_id_idx;

create index if not exists client_assignments_candidate_idx
  on public.client_assignments (candidate_id);

create index if not exists tasks_offen_assigned_to_idx
  on public.tasks (assigned_to) where status = 'offen';

create index if not exists candidate_history_created_by_idx on public.candidate_history (created_by);
create index if not exists client_assignments_created_by_idx on public.client_assignments (created_by);
create index if not exists tasks_created_by_idx on public.tasks (created_by);
create index if not exists candidates_berufsbild_idx on public.candidates (berufsbild);
create index if not exists client_positions_campaign_idx on public.client_positions (campaign_id);
create index if not exists close_meeting_summaries_client_idx on public.close_meeting_summaries (client_id);
create index if not exists ki_anrufe_geholt_von_idx on public.ki_anrufe (geholt_von);
create index if not exists candidate_messages_sent_by_idx on public.candidate_messages (sent_by);
create index if not exists client_comments_author_idx on public.client_comments (author_id);

analyze public.candidate_history;
analyze public.client_assignments;
analyze public.tasks;
