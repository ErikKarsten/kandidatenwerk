# Kandidatenwerk

Recruiting-Portal für die Agentur: Bewerber (Leads) kommen aus Meta Lead Ads, Leadtable und Kanzleistelle24, werden Kunden (meist Kanzleien) und deren Kampagnen zugeordnet und durch eine Status-Pipeline geführt. Kunden sehen ihre Kandidaten in einem eigenen Portal.

Live: https://kandidatenwerk.kanzleistelle24.de

## Überblick

| Bereich | Pfad | Wer |
|---|---|---|
| Internes Dashboard | `/dashboard` | Team (`agency_admin`, `agency_member`) |
| Kunden-Portal | `/portal` | Kunden-Logins (`client`) |
| Login / Einladung | `/login`, `/set-password` | alle |

Die Trennung macht [src/middleware.ts](src/middleware.ts) anhand von `profiles.role`. Die eigentliche Absicherung liegt in den RLS-Policies der Datenbank und in Rollenprüfungen der Server Actions ([src/lib/auth-guards.ts](src/lib/auth-guards.ts)).

## Technik

- **Next.js 16 / React 19** (App Router, Server Actions). Achtung: Next 16 hat Breaking Changes, siehe [AGENTS.md](AGENTS.md).
- **Cloudflare Workers** über den OpenNext-Adapter (`@opennextjs/cloudflare`), Einstieg [custom-worker.ts](custom-worker.ts), Konfiguration [wrangler.jsonc](wrangler.jsonc).
- **Supabase**: Postgres mit RLS, Auth, Storage.
- Tailwind 4 + shadcn/ui, Leaflet (Karte), Brevo (Mails), Anthropic API (Extraktion der Zusatzfelder).

## Lokal starten

```bash
npm ci
cp .env.example .env.local   # Werte eintragen
npm run dev                   # http://localhost:3000
```

**Achtung:** Es gibt keine separate Test-Datenbank. Lokal arbeitet die App gegen die Live-Datenbank. Mit `BREVO_API_KEY` gehen echte Mails raus, mit den Leadtable-/Meta-/Kanzleistelle-Schlüsseln werden echte Dienste angesprochen. Schlüssel, die man nicht braucht, leer lassen.

## Umgebungsvariablen

Siehe [.env.example](.env.example). Live sind alle Geheimnisse als Secrets im Cloudflare-Worker hinterlegt (`npx wrangler secret list`); die `NEXT_PUBLIC_*`-Werte werden beim Build eingebaut.

## Deployen

Es gibt keine automatische Auslieferung. Deployt wird von Hand aus einem sauberen Stand von `main`:

```bash
git checkout main && git pull
npm run deploy               # opennextjs-cloudflare build + deploy
```

- Voraussetzung: `npx wrangler login` mit dem Cloudflare-Konto, in dem der Worker `kandidatenwerk` liegt.
- OpenNext baut die Werte aus `.env.local` als Fallback in das Paket ein. Worker-Secrets haben Vorrang, fehlende Secrets würden aber aus `.env.local` gefüllt.
- Rückgängig machen: `npx wrangler rollback`.
- Logs live mitlesen: `npx wrangler tail kandidatenwerk`.

## Hintergrundjobs

| Job | Takt | Wo |
|---|---|---|
| Kampagnen-Automationen (Mails) | alle 5 Min. | Cloudflare Cron → `/api/cron/run-automations` |
| Meta-Leads-Sync | alle 30 Min. | Cloudflare Cron → `/api/cron/meta-leads-sync` |
| Kanzleistelle24-Sync | stündlich | Cloudflare Cron → `/api/cron/sync-kanzleistelle` |
| Erinnerung an fällige Aufgaben | täglich 06:00 UTC | Cloudflare Cron → `/api/cron/task-reminders` |
| Liste „In Prüfung“ (KI-Anrufe) an die prüfende Person | werktags 06:00 UTC | Cloudflare Cron → `/api/cron/ki-pruefung` |
| Tagesbericht KI-Anrufe (alle Anrufe des Tages, wer nicht erreicht wurde) | stündlich, Mail werktags 19 Uhr deutscher Zeit | Cloudflare Cron → `/api/cron/ki-tagesbericht` |
| Cron-Wächter | täglich | GitHub Actions (`scripts/check-cron-health.ts`) |
| Kampagnen-Rematch | täglich | GitHub Actions |
| Dublettenprüfung | täglich | GitHub Actions |
| Leadtable Full-Sync | – | GitHub Actions, **bewusst deaktiviert** (seit 25.09.2026) |

Die Cloudflare-Crons sind in [wrangler.jsonc](wrangler.jsonc) (`triggers.crons`) und [custom-worker.ts](custom-worker.ts) definiert und rufen die Routen mit `CRON_SECRET` auf. Jeder Lauf wird in `cron_job_runs` protokolliert; bei Fehlschlag bekommen die Admins eine Mail (höchstens alle 12 Std. je Job), der tägliche Cron-Wächter meldet ausbleibende Läufe. Die GitHub-Workflows der drei Cloudflare-Jobs bleiben als manueller Notfall-Start erhalten.

Der Echtzeit-Webhook für Meta liegt unter `/api/webhooks/meta-leadgen` (Signaturprüfung mit `META_APP_SECRET`).

## KI-Anrufe bei Bewerbern (Paket 118)

Der Telefon-Bot (Repo „ki voice agent“, `npm run bewerber-anrufe`) ruft Bewerber an und meldet das Ergebnis über `/api/ki-anrufe` zurück. Er meldet sich mit einem persönlichen API-Schlüssel an (Einstellungen → Mein Konto → Claude-Zugang) und handelt im Namen dieser Person. Die Logik steckt in [src/lib/ki-anrufe.ts](src/lib/ki-anrufe.ts), jeder Versuch steht in der Tabelle `ki_anrufe`.

- **Wer angerufen wird:** Status „Neu“, „Nicht erreicht“ oder „2x nicht erreicht + Mail“ mit deutscher Telefonnummer, ohne Musterdatensätze und Active Sourcing. Es gibt höchstens 3 Versuche ohne Erfolg, mit mindestens einem Tag Abstand. Vereinbarte Rückrufe kommen zuerst. Angerufen wird Mo–Fr von 9 bis 19 Uhr. Hat jemand aus dem Team den Kandidaten in den letzten 24 Stunden bearbeitet, wartet der Bot.
- **Gespräch geführt:** Profil, PLZ und Gesprächsnotiz werden übernommen, der Status wird **„In Prüfung“**. Vorqualifiziert wird nur nach Prüfung durch das Team.
- **„Lieber mit einem Menschen“:** Die prüfende Person (`agency_settings.ki_pruefer_id`, sonst der Schlüsselinhaber) bekommt eine Aufgabe mit Mail. Der Status wird „In Kontakt“, der Bot ruft nicht mehr an.
- **Nicht erreicht:** Es entsteht eine Verlaufsnotiz je Versuch. „Neu“ wird zu „Nicht erreicht“.
- **Bewerbertelefonie** (Paket 119, Seitenleiste → KI-Anrufe, `/dashboard/bewerbertelefonie`) zeigt Anrufe, Gespräche, Erreichbarkeit, Gesprächsdauer und Ergebnisse je Zeitraum. Jedes Gespräch ist mit Mitschrift, Profil und Aufnahme gespeichert; die Aufnahmen liegen als MP3 im privaten Bucket `ki-anrufe`.
- Die Seitenleiste zeigt „In Prüfung“ mit Zähler. Werktags um 06:00 UTC geht eine Mail mit allen Kandidaten „In Prüfung“ an die prüfende Person (`/api/cron/ki-pruefung`).
- Werktags um 19 Uhr deutscher Zeit kommt ein Tagesbericht an die prüfende Person und an den Inhaber des API-Schlüssels, mit dem der Bot läuft (`/api/cron/ki-tagesbericht`): Gespräche nach Ergebnis, Rückrufe, wer nicht erreicht wurde (mit Versuch n/3 – nach dem dritten Versuch entscheidet ein Mensch) und die Größe der Warteschlange. Ohne Anrufe am Tag keine Mail.
- **Starten-Knopf** (Paket 121): Oben in der Bewerbertelefonie startet und pausiert das Team die KI-Anrufe, optional mit Tageslimit. Das Bot-Programm (`npm run bewerber-anrufe` im Repo ki-voice-agent) läuft dauerhaft und ruft nur an, solange „Läuft“ eingestellt ist; pausiert fragt es jede Minute nach. Ein laufendes Gespräch wird beim Pausieren zu Ende geführt. Jede Anfrage des Bots setzt `agency_settings.ki_bot_kontakt_am` – die Seite zeigt damit, ob das Programm gerade verbunden ist.
- Status, die der Bot setzt (Paket 120): „In Prüfung“ nach einem Gespräch, „Abgelehnt“ wenn die Person selbst kein Interesse hat (ohne Absage-Mail), „Nicht erreicht“ nur aus „Neu“. „2x nicht erreicht + Mail“ setzt nur ein Mensch.

| Aufruf | Zweck |
|---|---|
| `GET /api/ki-anrufe` | Überblick: Anrufzeit, Größe der Warteschlange |
| `POST /api/ki-anrufe/naechster` | Nächsten Kandidaten holen; er bleibt 20 Min. gesperrt |
| `POST /api/ki-anrufe/:id/ergebnis` | Ergebnis mit Profil melden |
| `POST /api/ki-anrufe/:id/freigeben` | Zurückgeben ohne Anruf (zählt nicht als Versuch) |
| `POST /api/ki-anrufe/:id/aufnahme` | Aufnahme als `audio/mpeg` (max. 20 MB) |

## Datenbank

- Migrationen liegen in [supabase/migrations/](supabase/migrations/) und werden **von Hand im Supabase SQL Editor** ausgeführt, nicht per CLI.
- `service_role` bekommt Rechte auf neue Tabellen, Sequenzen und Funktionen seit `20261002000002_default_privileges_service_role.sql` automatisch. Für `authenticated` (alle Logins, auch Portal-Kunden) bleibt jedes Recht bewusst explizit.

### Checkliste für neue Migrationen

1. **RLS einschalten:** `alter table public.<tabelle> enable row level security;`
2. **Policies schreiben:** Agentur-Daten immer mit `public.current_user_is_staff()` absichern, Portal-Zugriff nur über die Zuordnung zum eigenen Kunden. Ohne Policy für `authenticated` ist die Tabelle für Logins gesperrt (z. B. `bug_reports`, Zugriff nur über Server Actions).
3. **Rechte für Logins:** nur wenn nötig `grant select[, insert, update, delete] on public.<tabelle> to authenticated;` – in derselben Migration, nicht als Nachzügler.
4. **Schema-Cache neu laden:** `notify pgrst, 'reload schema';`
5. **Typen aktualisieren:** `node scripts/gen-types.mjs`
6. **Im SQL Editor ausführen** und danach im Dashboard bzw. mit einem Skript prüfen, dass Lesen/Schreiben mit der vorgesehenen Rolle klappt.
- Typen neu erzeugen: `node scripts/gen-types.mjs` (schreibt `src/types/database.ts`).

## Skripte

Wartungs- und Import-Skripte unter [scripts/](scripts/), Aufruf mit `npx tsx scripts/<name>.ts`. Sie lesen `.env.local` und arbeiten mit dem Service-Role-Schlüssel direkt auf der Live-Datenbank. Die meisten haben einen `--dry-run`- oder `--limit`-Modus; vor dem ersten Lauf den Kopfkommentar des Skripts lesen.

## Projektsteuerung

Aufgaben, Entscheidungen und der Feature-Stand werden in Atlas im Projekt „Kandidatenwerk“ gepflegt.
