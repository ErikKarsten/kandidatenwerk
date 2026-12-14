-- Paket 130 (Noah, 14.12.2026): Der KI-Bot ruft auch alte Kandidaten mit offener Aufgabe
-- „Kontaktieren, ob Jobwechsel relevant ist“ an (Nachfassen). art unterscheidet die Anrufe,
-- aufgabe_id merkt sich die Aufgabe, die nach dem Gespräch erledigt wird.
alter table public.ki_anrufe add column if not exists art text not null default 'bewerbung'
  check (art in ('bewerbung', 'reaktivierung'));
alter table public.ki_anrufe add column if not exists aufgabe_id uuid references public.tasks(id) on delete set null;
create index if not exists ki_anrufe_aufgabe_idx on public.ki_anrufe (aufgabe_id) where aufgabe_id is not null;
