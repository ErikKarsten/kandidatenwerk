-- Paket 119: Bereich "Bewerbertelefonie" - Monitoring der KI-Anrufe wie im CRM (KI-Vertrieb).
-- Je Anruf zusätzlich Mitschrift, ausgewertetes Profil, Stimme und Aufnahme (MP3 im Bucket ki-anrufe).
alter table public.ki_anrufe
  add column if not exists transkript jsonb,
  add column if not exists profil jsonb,
  add column if not exists stimme text,
  add column if not exists aufnahme_pfad text;

comment on column public.ki_anrufe.transkript is 'Mitschrift [{speaker: bot|lead, text, startMs}] (Paket 119).';
comment on column public.ki_anrufe.profil is 'Vom Bot aus der Mitschrift erstelltes Profil, alle Felder (Paket 119).';
comment on column public.ki_anrufe.aufnahme_pfad is 'Pfad der Aufnahme im Bucket ki-anrufe (Paket 119).';

create index if not exists ki_anrufe_geholt_idx on public.ki_anrufe (geholt_am desc);

-- Lesen für das Team (Seite /dashboard/bewerbertelefonie); schreiben nur die Schnittstelle.
drop policy if exists "Team liest KI-Anrufe" on public.ki_anrufe;
create policy "Team liest KI-Anrufe" on public.ki_anrufe
  for select to authenticated using (public.current_user_is_staff());
grant select on public.ki_anrufe to authenticated;

-- Aufnahmen privat; abgespielt über kurzlebige signierte Links vom Server.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('ki-anrufe', 'ki-anrufe', false, 20971520, array['audio/mpeg'])
on conflict (id) do nothing;

NOTIFY pgrst, 'reload schema';
