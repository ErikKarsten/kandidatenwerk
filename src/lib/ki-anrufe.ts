// KI-Anrufe bei Bewerbern (Paket 118, Wunsch Noah 02.12.2026). Der Telefon-Bot (Repo
// "ki voice agent") holt sich über /api/ki-anrufe den nächsten Kandidaten, führt das
// Vorgespräch und meldet das Ergebnis zurück. Hier liegt die Logik:
// - Warteschlange: Status neu, nicht erreicht oder 2x nicht erreicht + Mail, mit Telefonnummer.
//   Höchstens 3 Versuche ohne Erfolg, ein Tag Abstand (vormittags nicht erreicht: ab 16 Uhr nochmal), Rückrufe zuerst.
// - Ergebnis: Hat der Bot mit der Person gesprochen, landet sie auf "in Prüfung" (nicht
//   automatisch vorqualifiziert) - das Profil prüft jemand aus dem Team (agency_settings.ki_pruefer_id).
// - Möchte die Person lieber mit einem Menschen sprechen: Aufgabe mit Mail an die prüfende
//   Person, Status "in Kontakt", der Bot ruft nicht mehr an.
// - Status, die der Bot setzt (Noah, 02.12.2026, Paket 120): "in Prüfung" (Profil aufgenommen
//   bzw. gesprochen), "abgelehnt" (die Person hat selbst kein Interesse - ohne Absage-Mail),
//   "nicht erreicht" (nur von "neu" aus). "2x nicht erreicht + Mail" setzt nur ein Mensch.
import type { SupabaseClient } from "@supabase/supabase-js"
import { KOLLEGIN_AUFGABE_ENDE } from "@/lib/vorstellung-text"
import type { Database } from "@/types/database"
import { addCandidateNote, createTask, setCandidateStatus, setTaskStatus } from "@/lib/kern"
import { geocodePlz } from "@/lib/geocode-plz"
import { fetchBerufsbilder } from "@/lib/berufsbild-db"
import { SAMPLE_TAG } from "@/lib/candidate-tags"
import { RECALL_STATUS } from "@/lib/candidate-status"

type KernDb = SupabaseClient<Database>
// ki_anrufe und agency_settings.ki_pruefer_id sind neuer als src/types/database.ts.
type Db = SupabaseClient

export const KI_ANRUF_STATUS = ["neu", "nicht_erreicht", "nicht_erreicht_mail"] as const
export const MAX_NICHT_ERREICHT = 3
export const MAX_RUECKRUFE = 3
// "Ein Tag Abstand" mit etwas Spielraum, damit der nächste Versuch am Folgetag zur ähnlichen Zeit klappt.
export const ABSTAND_MS = 20 * 3600_000
// So lange gilt ein geholter Anruf als "telefoniert gerade".
export const SPERRE_MS = 20 * 60_000
// Hat jemand aus dem Team den Kandidaten gerade bearbeitet (Notiz, Status), wartet der Bot einen Tag.
export const RUHE_NACH_TEAM_MS = 24 * 3600_000
// Dieselbe Telefonnummer höchstens alle 6 Std. anrufen, auch über Dubletten (mehrere Kandidaten mit
// derselben Nummer) hinweg – sonst wirkt es wie Spam (Noah, 14.12.2026, Paket 128). Ausnahme:
// ein vereinbarter Rückruf darf früher sein.
export const NUMMER_ABSTAND_MS = 6 * 3600_000
// Paket 133 (Noah, 14.12.2026): Vormittags (vor 12 Uhr) nicht erreicht -> am selben Tag ab 16 Uhr
// noch einmal versuchen statt erst am Folgetag. Der 6-Std.-Abstand pro Nummer gilt weiter.
export const VORMITTAG_BIS_STUNDE = 12
export const NACHMITTAG_AB_STUNDE = 16
export const NOTIZ_PREFIX = "KI-Anruf"
// Paket 130 (Noah, 14.12.2026): alte Kandidaten mit offener Aufgabe „Kontaktieren, ob Jobwechsel
// relevant ist“ ruft der Bot mit eigenem Einstieg an (Nachfassen), nach den neuen Bewerbern.
// Nach dem Gespräch ist die Aufgabe erledigt; „nicht mehr relevant“ → „Derzeit nicht auf Suche“.
export const REAKTIVIERUNG_AUFGABE = "%jobwechsel%relevant%"
// Bei diesen Status ruft der Bot trotz offener Aufgabe nicht an (das Team ist dran bzw. abgeschlossen).
const REAKTIVIERUNG_NICHT = new Set<string>(["abgelehnt", "in_kontakt", RECALL_STATUS])
export type AnrufArt = "bewerbung" | "reaktivierung"

export const BOT_ERGEBNISSE = [
  "profil_aufgenommen",
  "rueckruf",
  "mitarbeiter_gewuenscht",
  "nicht_auf_suche",
  "kein_interesse",
  "do_not_call",
  "nicht_erreicht",
  "voicemail",
  "sonstiges",
  "fehler",
] as const
export type BotErgebnis = (typeof BOT_ERGEBNISSE)[number]

// Mit der Person gesprochen: Status "in Prüfung" bzw. "abgelehnt", der Bot ruft nicht mehr an.
const GESPROCHEN = new Set<string>(["profil_aufgenommen", "nicht_auf_suche", "kein_interesse", "do_not_call", "sonstiges"])
// Endgültig: nie wieder anrufen, auch wenn der Status später zurückgesetzt wird.
const ENDGUELTIG = new Set<string>([...GESPROCHEN, "mitarbeiter_gewuenscht"])
const NICHT_ERREICHT = new Set<string>(["nicht_erreicht", "voicemail", "fehler"])
// Die Person will selbst nicht (mehr): "abgelehnt" statt Prüfung.
export const SELBST_ABGESAGT = new Set<string>(["kein_interesse", "do_not_call"])

// Paket 135 (Noah, 17.12.2026): Wer mit einem Menschen sprechen möchte, bekommt eine Aufgabe fürs Team
// und keinen KI-Anruf mehr. Der Bot hatte das teils als "rueckruf" gemeldet - dann rief die KI erneut
// an (drei Beschwerden). Steht der Wunsch in Zusammenfassung oder Rückruf-Notiz, gilt das Ergebnis
// deshalb als "mitarbeiter_gewuenscht".
const MENSCH_GEWUENSCHT = /menschliche[nr]? (Kollegin|Kollegen|Mitarbeiter|Ansprechpartner)|mit einem Menschen|mit (einer|einem) (Kollegin|Kollegen|Mitarbeiterin|Mitarbeiter) (sprechen|reden|telefonieren)/i
export function ergebnisKorrigieren(ergebnis: BotErgebnis, ...texte: (string | null | undefined)[]): BotErgebnis {
  if (ergebnis !== "rueckruf") return ergebnis
  return texte.some((t) => t && MENSCH_GEWUENSCHT.test(t)) ? "mitarbeiter_gewuenscht" : ergebnis
}
// Nie wieder anrufen, egal ob beim Bewerbungs- oder Nachfass-Anruf festgehalten.
const NIE_WIEDER = new Set<string>(["mitarbeiter_gewuenscht", "do_not_call", "kein_interesse"])

// Status nach einem Anruf (null: unverändert).
export function statusNachAnruf(ergebnis: BotErgebnis, statusVorher: string | null | undefined, art: AnrufArt = "bewerbung"): string | null {
  if (SELBST_ABGESAGT.has(ergebnis)) return "abgelehnt"
  // Alter Kandidat, Wechsel nicht mehr relevant: in 6 Monaten erneut anrufen (Paket 85).
  if (art === "reaktivierung" && ergebnis === "nicht_auf_suche") return RECALL_STATUS
  if (GESPROCHEN.has(ergebnis)) return "in_pruefung"
  if (ergebnis === "mitarbeiter_gewuenscht") return "in_kontakt"
  // Nicht erreicht: nur "neu" wird zu "nicht erreicht"; technische Fehler ändern nichts.
  if ((ergebnis === "nicht_erreicht" || ergebnis === "voicemail") && statusVorher === "neu") return "nicht_erreicht"
  return null
}

// Absage-Mail ("wir haben uns für einen anderen Kandidaten entschieden") passt nicht, wenn die
// Person selbst abgesagt hat: aktive Automatisierungen "Status → abgelehnt" ihrer Kampagnen als
// übersprungen vermerken, bevor der Status gesetzt wird. Liefert die Anzahl.
export async function absageMailUeberspringen(db: Db, kandidatId: string): Promise<number> {
  const [{ data: k }, { data: zu }] = await Promise.all([
    db.from("candidates").select("campaign_id").eq("id", kandidatId).maybeSingle(),
    db.from("client_assignments").select("campaign_id").eq("candidate_id", kandidatId).is("removed_at", null),
  ])
  const kampagnen = [k?.campaign_id, ...(zu ?? []).map((z) => z.campaign_id)].filter((id): id is string => !!id)
  if (!kampagnen.length) return 0
  const { data: autos } = await db
    .from("campaign_automations")
    .select("id")
    .in("campaign_id", kampagnen)
    .eq("active", true)
    .eq("trigger", "status_change")
    .eq("trigger_status", "abgelehnt")
  let n = 0
  for (const a of autos ?? []) {
    const { error } = await db.from("campaign_automation_runs").insert({ automation_id: a.id, candidate_id: kandidatId, status: "ki_uebersprungen" })
    if (!error) n++
  }
  return n
}

export const ERGEBNIS_LABEL: Record<BotErgebnis, string> = {
  profil_aufgenommen: "Profil aufgenommen",
  rueckruf: "Rückruf vereinbart",
  mitarbeiter_gewuenscht: "möchte mit einer Kollegin sprechen",
  nicht_auf_suche: "derzeit nicht auf Suche",
  kein_interesse: "kein Interesse",
  do_not_call: "möchte keine Anrufe mehr",
  nicht_erreicht: "nicht erreicht",
  voicemail: "Mailbox",
  sonstiges: "sonstiges",
  fehler: "technischer Fehler",
}

export interface AnrufZeile {
  candidate_id: string
  geholt_am: string
  beendet_am: string | null
  ergebnis: string | null
  rueckruf_um: string | null
  art?: string | null
}

export interface Faelligkeit {
  // 0 = vereinbarter Rückruf, 1 = noch nie angerufen, 2 = neuer Versuch, 3 = alter Kandidat (Nachfassen)
  prio: 0 | 1 | 2 | 3
  versuch: number
  // Sortierung innerhalb der Stufe (ms): früher = zuerst
  sortierung: number
}

// Ob und wie dringend ein Kandidat jetzt angerufen werden soll - null: nicht anrufen.
export function faelligkeit(zeilen: AnrufZeile[], now: number, erstelltAm: number): Faelligkeit | null {
  const echte = zeilen.filter((z) => z.ergebnis !== "freigegeben").sort((a, b) => Date.parse(b.geholt_am) - Date.parse(a.geholt_am))
  if (echte.some((z) => !z.beendet_am && now - Date.parse(z.geholt_am) < SPERRE_MS)) return null
  if (echte.some((z) => z.ergebnis && ENDGUELTIG.has(z.ergebnis))) return null
  const versuch = echte.length + 1
  const letzte = echte[0]
  // Neueste Bewerbungen zuerst.
  if (!letzte) return { prio: 1, versuch, sortierung: -erstelltAm }
  if (letzte.ergebnis === "rueckruf") {
    if (echte.filter((z) => z.ergebnis === "rueckruf").length > MAX_RUECKRUFE) return null
    const um = letzte.rueckruf_um ? Date.parse(letzte.rueckruf_um) : Date.parse(letzte.geholt_am) + ABSTAND_MS
    return um <= now ? { prio: 0, versuch, sortierung: um } : null
  }
  // Abgebrochene Anrufe ohne Ergebnis zählen wie ein technischer Fehler.
  const ohneErfolg = echte.filter((z) => NICHT_ERREICHT.has(z.ergebnis ?? "fehler")).length
  if (ohneErfolg >= MAX_NICHT_ERREICHT) return null
  const zuletzt = Date.parse(letzte.geholt_am)
  if (now < naechsterVersuchAb(zuletzt)) return null
  return { prio: 2, versuch, sortierung: zuletzt }
}

// Ab wann nach einem erfolglosen Versuch der nächste dran ist: vormittags angerufen -> am selben Tag
// ab 16 Uhr (deutsche Zeit), sonst ein Tag Abstand.
export function naechsterVersuchAb(zuletzt: number): number {
  const tag = berlinTagesbeginn(new Date(zuletzt)).getTime()
  if (zuletzt < tag + VORMITTAG_BIS_STUNDE * 3600_000) return Math.min(tag + NACHMITTAG_AB_STUNDE * 3600_000, zuletzt + ABSTAND_MS)
  return zuletzt + ABSTAND_MS
}

// Anrufzeit: siehe ki-anrufzeit.ts (Mo–Fr 9–19 Uhr, Sa–So 10–15 Uhr).
export { ANRUFZEIT_TEXT, inAnrufzeit } from "@/lib/ki-anrufzeit"
import { ANRUFZEIT_TEXT, inAnrufzeit } from "@/lib/ki-anrufzeit"

// Telefonnummer als +49… (nur deutsche Nummern), sonst null.
export function telefonE164(roh: string | null | undefined): string | null {
  if (!roh) return null
  let n = roh.replace(/[\s()/.\-–]/g, "")
  if (n.startsWith("00")) n = `+${n.slice(2)}`
  else if (n.startsWith("0")) n = `+49${n.slice(1)}`
  else if (/^49\d{9,}$/.test(n)) n = `+${n}`
  else if (/^1\d{9,10}$/.test(n)) n = `+49${n}`
  return /^\+49[1-9]\d{7,12}$/.test(n) ? n : null
}

export interface KiAuftrag {
  anrufId: string
  versuch: number
  // Paket 130: "reaktivierung" = alter Kandidat, eigener Einstieg im Skript
  art: AnrufArt
  // Wann die Person sich beworben hat (ISO)
  beworbenAm: string
  kandidat: {
    id: string
    vorname: string
    nachname: string
    telefon: string
    ausbildung: string | null
    stelle: string | null
    plz: string | null
    erreichbarkeit: string | null
    notizen: string | null
    quelle: string | null
  }
}

interface KandidatZeile {
  id: string
  first_name: string | null
  last_name: string | null
  phone: string | null
  status: string
  source: string | null
  created_at: string
  custom_fields: Record<string, unknown> | null
  berufsbild: string | null
  plz: string | null
  description: string | null
  campaigns: { title: string | null } | null
}

const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null)

// Abgebrochene Anrufe (Bot abgestürzt) freigeben, damit der Kandidat nicht gesperrt bleibt.
async function alteSperrenAufheben(db: Db): Promise<void> {
  await db
    .from("ki_anrufe")
    .update({ beendet_am: new Date().toISOString(), ergebnis: "fehler", zusammenfassung: "Kein Ergebnis gemeldet (Anruf abgebrochen)." })
    .is("beendet_am", null)
    .lt("geholt_am", new Date(Date.now() - SPERRE_MS).toISOString())
}

// Telefonnummern (+49…) aus KI-Anrufen; zurückgegebene ("freigegeben") zählen nicht, die klingelten nie.
export function kuerzlichAngerufeneNummern(anrufe: { ergebnis: string | null; candidates: { phone: string | null } | { phone: string | null }[] | null }[]): Set<string> {
  const nummern = new Set<string>()
  for (const a of anrufe) {
    if (a.ergebnis === "freigegeben") continue
    const kandidat = Array.isArray(a.candidates) ? a.candidates[0] : a.candidates
    const telefon = telefonE164(kandidat?.phone)
    if (telefon) nummern.add(telefon)
  }
  return nummern
}

export interface WarteEintrag {
  kandidat: KandidatZeile
  f: Faelligkeit
  telefon: string
  art: AnrufArt
  aufgabeId: string | null
}

const KANDIDAT_SPALTEN = "id, first_name, last_name, phone, status, source, created_at, custom_fields, berufsbild, plz, description, campaigns(title)"

export async function warteschlange(db: Db, now = Date.now()): Promise<WarteEintrag[]> {
  const [{ data: kandidaten, error }, { data: aufgaben, error: eA }] = await Promise.all([
    db
      .from("candidates")
      .select(KANDIDAT_SPALTEN)
      .in("status", [...KI_ANRUF_STATUS])
      .eq("is_demo", false)
      .not("phone", "is", null)
      .not("tags", "cs", `{${SAMPLE_TAG}}`),
    // Alte Kandidaten (Paket 130): offene Aufgabe „Kontaktieren, ob Jobwechsel relevant ist“.
    db.from("tasks").select("id, candidate_id").neq("status", "erledigt").ilike("title", REAKTIVIERUNG_AUFGABE).not("candidate_id", "is", null).order("created_at"),
  ])
  if (error) throw new Error(error.message)
  if (eA) throw new Error(eA.message)
  const aufgabeJeKandidat = new Map<string, string>()
  for (const a of (aufgaben ?? []) as { id: string; candidate_id: string }[]) if (!aufgabeJeKandidat.has(a.candidate_id)) aufgabeJeKandidat.set(a.candidate_id, a.id)
  const liste = ((kandidaten ?? []) as unknown as KandidatZeile[]).filter((k) => k.source !== "active_sourcing")
  const schonDa = new Set(liste.map((k) => k.id))
  const fehlend = [...aufgabeJeKandidat.keys()].filter((id) => !schonDa.has(id))
  for (let i = 0; i < fehlend.length; i += 200) {
    const { data, error: eK } = await db
      .from("candidates")
      .select(KANDIDAT_SPALTEN)
      .in("id", fehlend.slice(i, i + 200))
      .eq("is_demo", false)
      .not("phone", "is", null)
      .not("tags", "cs", `{${SAMPLE_TAG}}`)
    if (eK) throw new Error(eK.message)
    liste.push(...((data ?? []) as unknown as KandidatZeile[]))
  }
  if (liste.length === 0) return []
  const ids = liste.map((k) => k.id)

  const zeilen: AnrufZeile[] = []
  const zuletztVomTeam = new Set<string>()
  const verlaeufe: { candidate_id: string; content: string | null; created_at: string }[] = []
  for (let i = 0; i < ids.length; i += 200) {
    const teil = ids.slice(i, i + 200)
    const [{ data: anrufe, error: e1 }, { data: verlauf, error: e2 }] = await Promise.all([
      db.from("ki_anrufe").select("candidate_id, geholt_am, beendet_am, ergebnis, rueckruf_um, art").in("candidate_id", teil),
      db
        .from("candidate_history")
        .select("candidate_id, content, created_at")
        .in("candidate_id", teil)
        .gte("created_at", new Date(now - RUHE_NACH_TEAM_MS).toISOString()),
    ])
    if (e1) throw new Error(e1.message)
    if (e2) throw new Error(e2.message)
    zeilen.push(...((anrufe ?? []) as AnrufZeile[]))
    verlaeufe.push(...((verlauf ?? []) as { candidate_id: string; content: string | null; created_at: string }[]))
  }
  // Eigene Einträge des Bots zählen nicht: seine Notizen und die Statusänderung, die er im
  // selben Moment auslöst (höchstens 2 Minuten nach dem Ende eines KI-Anrufs).
  const botEnden = new Map<string, number[]>()
  for (const z of zeilen) if (z.beendet_am) botEnden.set(z.candidate_id, [...(botEnden.get(z.candidate_id) ?? []), Date.parse(z.beendet_am)])
  for (const v of verlaeufe) {
    const inhalt = String(v.content ?? "")
    if (inhalt.startsWith(NOTIZ_PREFIX)) continue
    const t = Date.parse(v.created_at)
    if (inhalt.startsWith("Status geändert:") && (botEnden.get(v.candidate_id) ?? []).some((ende) => t >= ende - 5_000 && t - ende < 120_000)) continue
    zuletztVomTeam.add(v.candidate_id)
  }

  // Nummern, die in den letzten 6 Std. angerufen wurden (egal bei welchem Kandidaten).
  const { data: juengste, error: e3 } = await db
    .from("ki_anrufe")
    .select("ergebnis, candidates(phone)")
    .gte("geholt_am", new Date(now - NUMMER_ABSTAND_MS).toISOString())
  if (e3) throw new Error(e3.message)
  const kuerzlichAngerufen = kuerzlichAngerufeneNummern((juengste ?? []) as { ergebnis: string | null; candidates: { phone: string | null } | { phone: string | null }[] | null }[])

  const proKandidat = new Map<string, AnrufZeile[]>()
  for (const z of zeilen) proKandidat.set(z.candidate_id, [...(proKandidat.get(z.candidate_id) ?? []), z])

  const ergebnis: WarteEintrag[] = []
  for (const k of liste) {
    const telefon = telefonE164(k.phone)
    if (!telefon || zuletztVomTeam.has(k.id)) continue
    const aufgabeId = aufgabeJeKandidat.get(k.id) ?? null
    const e = eintragFuer(proKandidat.get(k.id) ?? [], now, Date.parse(k.created_at), k.status, aufgabeId)
    if (e && (e.f.prio === 0 || !kuerzlichAngerufen.has(telefon))) ergebnis.push({ kandidat: k, telefon, ...e })
  }
  return ergebnis.sort((a, b) => a.f.prio - b.f.prio || a.f.sortierung - b.f.sortierung)
}

// Ob und wie ein Kandidat angerufen wird. Mit offener Jobwechsel-Aufgabe: als alter Kandidat
// (Nachfassen) - dann zählen nur die Nachfass-Anrufe, ein laufender Anruf sperrt aber immer.
export function eintragFuer(zeilen: AnrufZeile[], now: number, erstelltAm: number, status: string, aufgabeId: string | null): { f: Faelligkeit; art: AnrufArt; aufgabeId: string | null } | null {
  if (!aufgabeId) {
    const f = faelligkeit(zeilen, now, erstelltAm)
    return f ? { f, art: "bewerbung", aufgabeId: null } : null
  }
  if (REAKTIVIERUNG_NICHT.has(status)) return null
  if (zeilen.some((z) => z.ergebnis !== "freigegeben" && !z.beendet_am && now - Date.parse(z.geholt_am) < SPERRE_MS)) return null
  if (zeilen.some((z) => z.ergebnis && NIE_WIEDER.has(z.ergebnis))) return null
  const f = faelligkeit(zeilen.filter((z) => z.art === "reaktivierung"), now, erstelltAm)
  if (!f) return null
  return { f: { ...f, prio: f.prio === 0 ? 0 : 3 }, art: "reaktivierung", aufgabeId }
}

// Alter Kandidat: Berufsbild als Klartext (für „Sie hatten sich als … beworben“) und was damals in
// den Zusatzfeldern stand, damit der Bot nur nachfragt, was sich geändert hat.
async function alteAngaben(db: Db, k: KandidatZeile): Promise<{ berufsbild: string | null; angaben: string | null }> {
  const [berufsbilder, { data: defs }] = await Promise.all([fetchBerufsbilder(db as unknown as KernDb), db.from("custom_field_definitions").select("key, label")])
  const label = new Map(((defs ?? []) as { key: string; label: string }[]).map((d) => [d.key, d.label]))
  const zeilen = Object.entries(k.custom_fields ?? {})
    .filter(([key, v]) => key !== "weitere_antworten" && text(v))
    .map(([key, v]) => `${label.get(key) ?? key}: ${text(v)}`)
  return {
    berufsbild: berufsbilder.find((b) => b.value === k.berufsbild)?.label ?? null,
    angaben: zeilen.length ? `Damals angegeben – ${zeilen.join("; ")}` : null,
  }
}

// Nächsten Kandidaten holen und für 20 Minuten sperren. null: gerade nichts anzurufen.
// --- Starten / Pausieren aus Kandidatenwerk (Paket 121) ---------------------------------------
// Der Bot läuft dauerhaft (Mac oder Server) und fragt regelmäßig nach dem nächsten Anruf.
// Angerufen wird nur, solange in der Bewerbertelefonie „Läuft“ eingestellt ist; optional mit
// Tageslimit. Jede Anfrage des Bots setzt ki_bot_kontakt_am (zeigt „Bot verbunden“).
export interface KiSteuerung {
  aktiv: boolean
  tageslimit: number | null
  geaendertVon: string | null
  geaendertAm: string | null
  botKontaktAm: string | null
}
export const BOT_ONLINE_MS = 3 * 60_000
// So lange wartet der Bot, wenn pausiert (damit „Starten“ schnell wirkt) bzw. das Tageslimit erreicht ist.
export const PAUSE_WARTEN_S = 60
export const LIMIT_WARTEN_S = 15 * 60

export async function steuerungLesen(db: Db): Promise<KiSteuerung> {
  const { data } = await db
    .from("agency_settings")
    .select("ki_anrufe_aktiv, ki_anrufe_tageslimit, ki_anrufe_geaendert_von, ki_anrufe_geaendert_am, ki_bot_kontakt_am")
    .limit(1)
    .maybeSingle()
  return {
    aktiv: data?.ki_anrufe_aktiv === true,
    tageslimit: (data?.ki_anrufe_tageslimit as number | null | undefined) ?? null,
    geaendertVon: (data?.ki_anrufe_geaendert_von as string | null | undefined) ?? null,
    geaendertAm: (data?.ki_anrufe_geaendert_am as string | null | undefined) ?? null,
    botKontaktAm: (data?.ki_bot_kontakt_am as string | null | undefined) ?? null,
  }
}

export async function botKontakt(db: Db, now = new Date()): Promise<void> {
  await db.from("agency_settings").update({ ki_bot_kontakt_am: now.toISOString() }).not("agency_id", "is", null)
}

export function botOnline(botKontaktAm: string | null, now = Date.now()): boolean {
  return !!botKontaktAm && now - new Date(botKontaktAm).getTime() < BOT_ONLINE_MS
}

// 00:00 Uhr deutscher Zeit am Tag von `now`.
export function berlinTagesbeginn(now = new Date()): Date {
  const t = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
      .formatToParts(now)
      .map((p) => [p.type, p.value])
  )
  const wand = Date.UTC(+t.year, +t.month - 1, +t.day, +t.hour, +t.minute, +t.second)
  const versatz = wand - Math.floor(now.getTime() / 1000) * 1000
  return new Date(Date.UTC(+t.year, +t.month - 1, +t.day) - versatz)
}

// Anrufe heute (laufende mitgezählt, zurückgegebene nicht).
export async function anrufeHeute(db: Db, now = new Date()): Promise<number> {
  const { count } = await db
    .from("ki_anrufe")
    .select("id", { count: "exact", head: true })
    .gte("geholt_am", berlinTagesbeginn(now).toISOString())
    .or("ergebnis.is.null,ergebnis.neq.freigegeben")
  return count ?? 0
}

export async function naechsterAnruf(db: Db, userId: string, now = new Date()): Promise<{ auftrag: KiAuftrag | null; grund?: string; warten?: number }> {
  const [st] = await Promise.all([steuerungLesen(db), botKontakt(db, now)])
  if (!st.aktiv) return { auftrag: null, grund: "In Kandidatenwerk pausiert (Bewerbertelefonie → „Starten“).", warten: PAUSE_WARTEN_S }
  if (!inAnrufzeit(now)) return { auftrag: null, grund: `Außerhalb der Anrufzeit (${ANRUFZEIT_TEXT}).` }
  if (st.tageslimit) {
    const n = await anrufeHeute(db, now)
    if (n >= st.tageslimit) return { auftrag: null, grund: `Tageslimit erreicht (${n}/${st.tageslimit}).`, warten: LIMIT_WARTEN_S }
  }
  await alteSperrenAufheben(db)
  const liste = await warteschlange(db, now.getTime())
  for (const { kandidat: k, f, telefon, art, aufgabeId } of liste.slice(0, 5)) {
    // Der eindeutige Index (offener Anruf je Kandidat) verhindert doppeltes Holen.
    const { data: anruf, error } = await db
      .from("ki_anrufe")
      .insert({ candidate_id: k.id, versuch: f.versuch, status_vorher: k.status, geholt_von: userId, art, aufgabe_id: aufgabeId })
      .select("id")
      .single()
    if (error || !anruf) continue
    const felder = k.custom_fields ?? {}
    const alt = art === "reaktivierung" ? await alteAngaben(db, k) : null
    return {
      auftrag: {
        anrufId: anruf.id as string,
        versuch: f.versuch,
        art,
        beworbenAm: k.created_at,
        kandidat: {
          id: k.id,
          vorname: k.first_name?.trim() ?? "",
          nachname: k.last_name?.trim() ?? "",
          telefon,
          ausbildung: text(felder.ausbildung) ?? k.berufsbild,
          stelle: k.campaigns?.title ?? alt?.berufsbild ?? null,
          plz: text(felder.wohnort_plz) ?? k.plz,
          erreichbarkeit: text(felder.erreichbarkeit),
          notizen: [text(k.description), text(felder.weitere_antworten), alt?.angaben].filter(Boolean).join("\n").slice(0, 1500) || null,
          quelle: k.source,
        },
      },
    }
  }
  return { auftrag: null, grund: liste.length ? "Kandidaten gerade gesperrt." : "Niemand anzurufen." }
}

export async function anrufFreigeben(db: Db, anrufId: string): Promise<{ error: string } | null> {
  const { data, error } = await db
    .from("ki_anrufe")
    .update({ beendet_am: new Date().toISOString(), ergebnis: "freigegeben" })
    .eq("id", anrufId)
    .is("beendet_am", null)
    .select("id")
  if (error) return { error: error.message }
  return data?.length ? null : { error: "Anruf nicht gefunden oder schon beendet." }
}

export interface ErgebnisEingabe {
  ergebnis: BotErgebnis
  zusammenfassung?: string | null
  grund?: string | null
  dauerSekunden?: number | null
  sessionId?: string | null
  // Vereinbarter Rückruf: Zeitpunkt (ISO) und wie die Person ihn genannt hat
  rueckrufUm?: string | null
  rueckrufText?: string | null
  // Paket 119: Mitschrift, vollständiges Profil des Bots und Stimme fürs Monitoring
  transkript?: { speaker: "bot" | "lead"; text: string; startMs?: number }[] | null
  profilRoh?: Record<string, unknown> | null
  stimme?: string | null
  profil?: {
    plz?: string | null
    berufsbild?: string | null
    // Schlüssel wie custom_field_definitions
    felder?: Record<string, string | null>
    // Notiz im Format KANDIDATENPROFIL
    kandidatenprofil?: string | null
  } | null
}

export type TranskriptZeile = { speaker: "bot" | "lead"; text: string; startMs: number | null }

// Nur Sprecher und Text übernehmen, höchstens 400 Beiträge.
export function transkriptBereinigen(roh: ErgebnisEingabe["transkript"]): TranskriptZeile[] | null {
  if (!Array.isArray(roh)) return null
  const zeilen = roh
    .filter((z) => z && (z.speaker === "bot" || z.speaker === "lead") && typeof z.text === "string" && z.text.trim())
    .slice(0, 400)
    .map((z) => ({ speaker: z.speaker, text: z.text.trim().slice(0, 4000), startMs: typeof z.startMs === "number" ? z.startMs : null }))
  return zeilen.length ? zeilen : null
}

export const AUFNAHME_BUCKET = "ki-anrufe"
export const AUFNAHME_MAX_BYTES = 20 * 1024 * 1024

// Aufnahme (MP3) zu einem beendeten Anruf speichern.
export async function aufnahmeSpeichern(db: Db, anrufId: string, mp3: ArrayBuffer): Promise<{ error: string } | null> {
  const { data: anruf } = await db.from("ki_anrufe").select("id, beendet_am").eq("id", anrufId).maybeSingle()
  if (!anruf) return { error: "Anruf nicht gefunden." }
  const pfad = `${anrufId}.mp3`
  const { error } = await db.storage.from(AUFNAHME_BUCKET).upload(pfad, mp3, { contentType: "audio/mpeg", upsert: true })
  if (error) return { error: error.message }
  const { error: e2 } = await db.from("ki_anrufe").update({ aufnahme_pfad: pfad }).eq("id", anrufId)
  return e2 ? { error: e2.message } : null
}

export function pruefeEingabe(roh: unknown): ErgebnisEingabe | { error: string } {
  if (!roh || typeof roh !== "object") return { error: "JSON-Objekt erwartet." }
  const e = roh as Record<string, unknown>
  if (!BOT_ERGEBNISSE.includes(e.ergebnis as BotErgebnis)) return { error: `ergebnis muss eines von ${BOT_ERGEBNISSE.join(", ")} sein.` }
  if (e.rueckrufUm != null && Number.isNaN(Date.parse(String(e.rueckrufUm)))) return { error: "rueckrufUm ist kein Zeitpunkt." }
  if (e.transkript != null && !Array.isArray(e.transkript)) return { error: "transkript muss eine Liste sein." }
  return e as unknown as ErgebnisEingabe
}

function datumDe(iso: string): string {
  return new Date(iso).toLocaleString("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })
}

function berlinDatum(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(d)
}

export async function pruefendePerson(db: Db): Promise<string | null> {
  const { data } = await db.from("agency_settings").select("ki_pruefer_id").not("ki_pruefer_id", "is", null).limit(1).maybeSingle()
  return (data?.ki_pruefer_id as string | undefined) ?? null
}

// Profil in den Kandidaten schreiben: Zusatzfelder, PLZ mit Koordinaten, Berufsbild (nur wenn
// leer oder "sonstige") und den Text des Bots unten an die Beschreibung.
async function profilSchreiben(db: Db, kandidatId: string, profil: NonNullable<ErgebnisEingabe["profil"]>): Promise<string[]> {
  const [{ data: k }, { data: defs }, berufsbilder] = await Promise.all([
    db.from("candidates").select("custom_fields, notes, berufsbild").eq("id", kandidatId).single(),
    db.from("custom_field_definitions").select("key"),
    fetchBerufsbilder(db as unknown as KernDb),
  ])
  if (!k) return []
  const erlaubt = new Set((defs ?? []).map((d) => d.key as string))
  const felder: Record<string, unknown> = { ...((k.custom_fields as Record<string, unknown> | null) ?? {}) }
  const geaendert: string[] = []
  for (const [key, wert] of Object.entries(profil.felder ?? {})) {
    const v = text(wert)
    if (!v || !erlaubt.has(key) || felder[key] === v) continue
    felder[key] = v
    geaendert.push(key)
  }
  const update: Record<string, unknown> = {}
  if (geaendert.length) update.custom_fields = felder
  const plz = text(profil.plz)
  const geo = plz && /^\d{5}$/.test(plz) ? geocodePlz(plz) : null
  if (plz && geo) {
    update.plz = plz
    update.lat = geo.lat
    update.lng = geo.lng
    geaendert.push("PLZ")
  }
  const bb = text(profil.berufsbild)
  if (bb && bb !== k.berufsbild && (!k.berufsbild || k.berufsbild === "sonstige") && berufsbilder.some((b) => b.value === bb)) {
    update.berufsbild = bb
    geaendert.push("Berufsbild")
  }
  // Beschreibung (notes): nur die kurze Einschätzung, Randinfos und den Werdegang des Bots – ohne
  // Überschrift „KI-Anruf am …“ (Noah, 14.12.2026, Paket 129); die Daten stehen in den Feldern.
  const notiz = text(profil.kandidatenprofil)
  if (notiz) {
    update.notes = [text(k.notes), notiz].filter(Boolean).join("\n\n")
    geaendert.push("Beschreibung")
  }
  if (Object.keys(update).length) {
    const { error } = await db.from("candidates").update(update).eq("id", kandidatId)
    if (error) throw new Error(error.message)
  }
  return geaendert
}

// Ergebnis eines Anrufs verarbeiten. userId: Person hinter dem API-Schlüssel des Bots.
export async function anrufErgebnis(db: Db, userId: string, anrufId: string, e: ErgebnisEingabe): Promise<{ error: string } | { status: string | null }> {
  const { data: anruf } = await db.from("ki_anrufe").select("id, candidate_id, versuch, beendet_am, art, aufgabe_id").eq("id", anrufId).maybeSingle()
  if (!anruf) return { error: "Anruf nicht gefunden." }
  if (anruf.beendet_am) return { error: "Ergebnis wurde schon gemeldet." }
  const art: AnrufArt = anruf.art === "reaktivierung" ? "reaktivierung" : "bewerbung"
  const prefix = art === "reaktivierung" ? `${NOTIZ_PREFIX} Nachfassen` : NOTIZ_PREFIX
  const kandidatId = anruf.candidate_id as string
  const now = new Date()
  // Gesprochen, aber "sonstiges" ohne Gesprächsdauer: wie nicht erreicht behandeln.
  const ergebnis: BotErgebnis = e.ergebnis === "sonstiges" && !e.dauerSekunden ? "nicht_erreicht" : ergebnisKorrigieren(e.ergebnis, e.zusammenfassung, e.grund, e.rueckrufText)
  const rueckrufUm = ergebnis === "rueckruf" ? (e.rueckrufUm ? new Date(e.rueckrufUm) : new Date(now.getTime() + 24 * 3600_000)) : null

  const { error: updErr } = await db
    .from("ki_anrufe")
    .update({
      beendet_am: now.toISOString(),
      ergebnis,
      rueckruf_um: rueckrufUm?.toISOString() ?? null,
      dauer_sekunden: e.dauerSekunden ?? null,
      zusammenfassung: text(e.zusammenfassung) ?? text(e.grund),
      session_id: e.sessionId ?? null,
      transkript: transkriptBereinigen(e.transkript),
      profil: e.profilRoh && typeof e.profilRoh === "object" ? e.profilRoh : null,
      stimme: text(e.stimme),
    })
    .eq("id", anrufId)
  if (updErr) return { error: updErr.message }

  const kern = db as unknown as KernDb
  const { data: k } = await db.from("candidates").select("first_name, last_name, phone, status").eq("id", kandidatId).single()
  const name = `${k?.first_name ?? ""} ${k?.last_name ?? ""}`.trim()
  const zusammenfassung = text(e.zusammenfassung) ?? text(e.grund) ?? ""
  let neuerStatus: string | null = null
  const zeilen = [`${prefix} (Versuch ${anruf.versuch}): ${ERGEBNIS_LABEL[ergebnis]}${e.dauerSekunden ? `, ${Math.round(e.dauerSekunden / 60) || 1} Min.` : ""}`]
  // Nur wenn sie mehr sagt als das Ergebnis selbst (etwa "Mailbox").
  if (zusammenfassung && zusammenfassung.toLowerCase().replace(/[.!]$/, "") !== ERGEBNIS_LABEL[ergebnis].toLowerCase()) zeilen.push(zusammenfassung)

  if (GESPROCHEN.has(ergebnis) || ergebnis === "mitarbeiter_gewuenscht") {
    if (e.profil) {
      const geaendert = await profilSchreiben(db, kandidatId, e.profil)
      if (geaendert.length) zeilen.push(`Ins Profil übernommen: ${geaendert.join(", ")}.`)
    }
  }

  neuerStatus = statusNachAnruf(ergebnis, k?.status, art)
  if (neuerStatus === RECALL_STATUS) {
    zeilen.push("Wechsel derzeit nicht relevant – Status „Derzeit nicht auf Suche“, Wiedervorlage in 6 Monaten.")
  } else if (neuerStatus === "abgelehnt") {
    const n = k?.status === "abgelehnt" ? 0 : await absageMailUeberspringen(db, kandidatId)
    zeilen.push(`Status „Abgelehnt“ – die Person hat selbst kein Interesse${n ? " (ohne Absage-Mail)" : ""}.`)
  } else if (GESPROCHEN.has(ergebnis)) {
    zeilen.push("Status „In Prüfung“ – bitte Profil prüfen und den Status setzen.")
  } else if (ergebnis === "mitarbeiter_gewuenscht") {
    const pruefer = (await pruefendePerson(db)) ?? userId
    const wunsch = text(e.rueckrufText) ?? (e.rueckrufUm ? datumDe(e.rueckrufUm) : null)
    const aufgabe = await createTask(kern, userId, {
      title: `Bewerber anrufen – ${name || "Kandidat"} ${KOLLEGIN_AUFGABE_ENDE}`,
      description: [
        `${name} hat im KI-Anruf gesagt, dass sie/er das Vorgespräch lieber mit einem Menschen führen möchte.`,
        `Telefon: ${k?.phone ?? "–"}`,
        `Gewünschte Zeit: ${wunsch ?? "nicht genannt"}`,
        zusammenfassung,
      ].filter(Boolean).join("\n"),
      assignee: { assigned_to: pruefer, assigned_team: null },
      candidate_id: kandidatId,
      due_date: berlinDatum(e.rueckrufUm && Date.parse(e.rueckrufUm) > now.getTime() ? new Date(e.rueckrufUm) : now),
    })
    if ("error" in aufgabe) console.error("[ki-anrufe] Aufgabe fehlgeschlagen:", aufgabe.error)
    zeilen.push(`Wunschzeit: ${wunsch ?? "nicht genannt"}. Aufgabe zum Rückruf angelegt; der Bot ruft nicht mehr an.`)
  } else if (ergebnis === "rueckruf") {
    zeilen.push(`Der Bot ruft am ${datumDe(rueckrufUm!.toISOString())} wieder an${text(e.rueckrufText) ? ` (gewünscht: ${text(e.rueckrufText)})` : ""}.`)
  } else {
    // Nicht erreicht: nach dem letzten Versuch Schluss (Status siehe statusNachAnruf).
    const { data: alle } = await db.from("ki_anrufe").select("ergebnis, art").eq("candidate_id", kandidatId)
    const ohneErfolg = ((alle ?? []) as { ergebnis: string | null; art: string | null }[]).filter((z) => (z.art ?? "bewerbung") === art && NICHT_ERREICHT.has(z.ergebnis ?? "fehler")).length
    zeilen[0] = `${prefix} (Versuch ${ohneErfolg}/${MAX_NICHT_ERREICHT}): ${ERGEBNIS_LABEL[ergebnis]}`
    if (ohneErfolg >= MAX_NICHT_ERREICHT) zeilen.push(`${MAX_NICHT_ERREICHT} Versuche ohne Erfolg – der Bot ruft nicht mehr an.${art === "reaktivierung" ? " Die Aufgabe bleibt offen." : ""}`)
  }

  // Alter Kandidat: Mit der Person gesprochen → Aufgabe „Jobwechsel relevant?“ erledigt.
  if (art === "reaktivierung" && anruf.aufgabe_id && ENDGUELTIG.has(ergebnis)) {
    const r = await setTaskStatus(kern, userId, anruf.aufgabe_id as string, "erledigt")
    if (r && "error" in r) console.error("[ki-anrufe] Aufgabe erledigen fehlgeschlagen:", r.error)
    else zeilen.push("Aufgabe „Kontaktieren, ob Jobwechsel relevant ist“ erledigt.")
  }

  await addCandidateNote(kern, userId, kandidatId, zeilen.join("\n"))
  if (neuerStatus && neuerStatus !== k?.status) {
    const r = await setCandidateStatus(kern, userId, kandidatId, neuerStatus)
    if ("error" in r) return { error: r.error }
  }
  return { status: neuerStatus }
}
