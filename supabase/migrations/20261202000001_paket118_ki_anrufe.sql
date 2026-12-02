-- Paket 118: Telefon-Bot (KI) ruft Bewerber an. Ein Eintrag je Anrufversuch: Warteschlange,
-- Sperre während des Gesprächs, Zählung der Versuche und vereinbarte Rückrufe.
-- Zugriff nur über die Schnittstelle /api/ki-anrufe (Service-Rolle), daher keine Policy für Logins.
create table if not exists public.ki_anrufe (
  id uuid primary key default gen_random_uuid(),
  candidate_id uuid not null references public.candidates(id) on delete cascade,
  versuch integer not null,
  status_vorher text,
  geholt_am timestamptz not null default now(),
  beendet_am timestamptz,
  -- profil_aufgenommen, rueckruf, mitarbeiter_gewuenscht, nicht_auf_suche, kein_interesse,
  -- do_not_call, nicht_erreicht, voicemail, sonstiges, fehler, freigegeben
  ergebnis text,
  rueckruf_um timestamptz,
  dauer_sekunden integer,
  zusammenfassung text,
  session_id text,
  geholt_von uuid references public.profiles(id) on delete set null
);

create index if not exists ki_anrufe_candidate_idx on public.ki_anrufe (candidate_id, geholt_am desc);
-- Höchstens ein offener Anruf je Kandidat (kein doppeltes Holen).
create unique index if not exists ki_anrufe_offen_idx on public.ki_anrufe (candidate_id) where beendet_am is null;

alter table public.ki_anrufe enable row level security;

comment on table public.ki_anrufe is
  'Anrufversuche des Telefon-Bots bei Bewerbern (Paket 118). Nur über /api/ki-anrufe.';

-- Wer die Ergebnisse prüft: bekommt die Rückruf-Aufgaben ("möchte mit einem Menschen sprechen")
-- und morgens die Liste der Kandidaten "in Prüfung". Leer: alle Admins.
alter table public.agency_settings
  add column if not exists ki_pruefer_id uuid references public.profiles(id) on delete set null;

comment on column public.agency_settings.ki_pruefer_id is
  'Prüft die Ergebnisse der KI-Anrufe (Paket 118): Rückruf-Aufgaben und tägliche Liste "in Prüfung". Leer: alle Admins.';

-- Live: Christina Hohler (Wunsch Noah, 02.12.2026). Auf Staging gibt es das Profil nicht.
update public.agency_settings
set ki_pruefer_id = '9edecffe-0c13-4734-9c42-96da7158ed62'
where ki_pruefer_id is null
  and exists (select 1 from public.profiles where id = '9edecffe-0c13-4734-9c42-96da7158ed62');

NOTIFY pgrst, 'reload schema';
