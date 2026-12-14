-- Paket 132 (14.12.2026): Kunden endgültig löschen, die aus Close übernommen wurden (bei
-- "Folgebesprechung zum SC – Angebot verschickt"), dann aber nicht gewonnen haben.
-- Freigabe des Nutzers: 11x "Lost SC (Angebot abgelehnt)", 1x "Ex-Kunde", 1x "Blacklist" –
-- endgültig löschen statt archivieren. Close-Status geprüft am 14.12.2026.
--
-- Mit weg: Kampagnen, Zuordnungen, Kanzleiprofil, Stellen, Standorte, Kommentare, Dateien-
-- Einträge, Aufgaben, Close-Übernahme (per Fremdschlüssel), die Demo-Kandidaten, die nur bei
-- diesen Kunden hängen, und die Portal-Logins. Gewinnt einer doch noch, legt die
-- Close-Übernahme ihn neu an.
--
-- Sicherung: bricht ab, wenn es nicht genau 13 Kunden sind (0 auf Staging) oder einer echte
-- Kandidaten oder Leads hat.

create temp table zu_loeschen (id uuid primary key) on commit drop;
insert into zu_loeschen (id) values
  ('7e855c08-0fcb-40db-b1b9-d9937da2ed8d'::uuid), -- Lost SC (Angebot abgelehnt)
  ('fd6ae74b-6355-4692-864a-6188053c3f8b'::uuid), -- Lost SC (Angebot abgelehnt)
  ('5b1d66c6-8529-4b87-a3b1-7a60a180bf7e'::uuid), -- Lost SC (Angebot abgelehnt)
  ('acfe230e-862c-4f7c-8987-4581d8763109'::uuid), -- Lost SC (Angebot abgelehnt)
  ('cc148db0-1216-4413-a0c0-64ca9caf44b2'::uuid), -- Lost SC (Angebot abgelehnt)
  ('ed64b2db-7c03-4ea1-9a3d-c6b9f8b4c97f'::uuid), -- Lost SC (Angebot abgelehnt)
  ('0fb3d91d-3b41-4c9d-9185-f7de3504cba5'::uuid), -- Lost SC (Angebot abgelehnt)
  ('8d9e62f2-11aa-4fee-9f18-88913d359537'::uuid), -- Lost SC (Angebot abgelehnt)
  ('fe48804f-2a6a-4974-99fd-7d817792681b'::uuid), -- Ex-Kunde
  ('e2b7b69d-a2ee-4372-9660-7eff42ad1c80'::uuid), -- Blacklist
  ('e4bfaae5-4b77-44db-a66d-38a60d6e4620'::uuid), -- Lost SC (Angebot abgelehnt)
  ('263d3125-2a2b-402b-be94-5c9e99688edd'::uuid), -- Lost SC (Angebot abgelehnt)
  ('390a4efe-76cc-4003-922b-cdce9cc621c2'::uuid); -- Lost SC (Angebot abgelehnt)

do $$
declare
  n int;
begin
  select count(*) into n from public.clients where id in (select id from zu_loeschen);
  -- 0 = Staging (dort gibt es diese Kunden nicht), dann löscht unten nichts.
  if n not in (0, 13) then raise exception 'Erwartet 13 Kunden, gefunden %', n; end if;

  select count(*) into n
  from public.client_assignments a join public.candidates k on k.id = a.candidate_id
  where a.client_id in (select id from zu_loeschen) and not k.is_demo;
  if n > 0 then raise exception '% echte Kandidaten zugeordnet - Abbruch', n; end if;

  select count(*) into n
  from public.candidates k join public.campaigns g on g.id = k.campaign_id
  where g.client_id in (select id from zu_loeschen) and not k.is_demo;
  if n > 0 then raise exception '% Leads in Kampagnen dieser Kunden - Abbruch', n; end if;
end $$;

-- Demo-Kandidaten, die nur bei diesen Kunden zugeordnet sind.
delete from public.candidates k
where k.is_demo
  and exists (select 1 from public.client_assignments a where a.candidate_id = k.id and a.client_id in (select id from zu_loeschen))
  and not exists (select 1 from public.client_assignments a where a.candidate_id = k.id and a.client_id not in (select id from zu_loeschen));

-- Portal-Logins (Profil hängt per Fremdschlüssel am Login).
delete from auth.users u
where u.id in (select p.id from public.profiles p where p.role = 'client' and p.client_id in (select id from zu_loeschen));

-- Kunden samt allem, was per Fremdschlüssel daran hängt.
delete from public.clients where id in (select id from zu_loeschen);
