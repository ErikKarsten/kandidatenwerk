-- Paket 121: Starten/Pausieren der KI-Anrufe bei Bewerbern aus Kandidatenwerk (Bewerbertelefonie).
-- Der Bot läuft dauerhaft (Mac oder Server) und ruft nur an, solange ki_anrufe_aktiv = true.
alter table public.agency_settings
  add column if not exists ki_anrufe_aktiv boolean not null default false,
  add column if not exists ki_anrufe_tageslimit integer check (ki_anrufe_tageslimit is null or ki_anrufe_tageslimit between 1 and 500),
  add column if not exists ki_anrufe_geaendert_von uuid references public.profiles(id) on delete set null,
  add column if not exists ki_anrufe_geaendert_am timestamptz,
  -- Letzte Anfrage des Bots (Herzschlag): zeigt in der Bewerbertelefonie, ob das Programm läuft.
  add column if not exists ki_bot_kontakt_am timestamptz;
