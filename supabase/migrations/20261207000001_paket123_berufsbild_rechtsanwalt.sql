-- Paket 123: Berufsbild „Rechtsanwalt“ (u. a. für Musterdatensätze von Rechtsanwält:innen).
-- Pflegbar wie alle Berufsbilder unter Einstellungen > Felder; hier nur der Eintrag.
insert into public.berufsbilder (key, label, sort_order)
values ('rechtsanwalt', 'Rechtsanwalt', 80)
on conflict (key) do nothing;
