// Bewerbertelefonie (Paket 119): Kennzahlen und Beschriftungen für das Monitoring der
// KI-Anrufe (Tabelle ki_anrufe, Paket 118) - wie "KI-Vertrieb" im CRM.
import { ERGEBNIS_LABEL, type BotErgebnis } from "@/lib/ki-anrufe"
import { addDays, type DateRange } from "@/lib/dashboard-stats"

export interface AnrufZeileListe {
  id: string
  candidate_id: string
  versuch: number
  geholt_am: string
  beendet_am: string | null
  ergebnis: string | null
  dauer_sekunden: number | null
  zusammenfassung: string | null
  stimme: string | null
  aufnahme_pfad: string | null
  rueckruf_um: string | null
}

// Mit der Person gesprochen (auch kurz, z. B. "passt gerade nicht").
export const GESPRAECH = new Set<string>(["profil_aufgenommen", "rueckruf", "mitarbeiter_gewuenscht", "nicht_auf_suche", "kein_interesse", "do_not_call", "sonstiges"])

export const ERGEBNIS_FARBE: Record<string, string> = {
  profil_aufgenommen: "#16a34a",
  mitarbeiter_gewuenscht: "#7c3aed",
  rueckruf: "#2563eb",
  nicht_auf_suche: "#8b5cf6",
  kein_interesse: "#6b7280",
  do_not_call: "#dc2626",
  sonstiges: "#6b7280",
  nicht_erreicht: "#f97316",
  voicemail: "#f59e0b",
  fehler: "#ef4444",
  laeuft: "#0ea5e9",
}

export function ergebnisLabel(ergebnis: string | null): string {
  if (!ergebnis) return "läuft gerade"
  return ERGEBNIS_LABEL[ergebnis as BotErgebnis] ?? ergebnis
}

export function istGespraech(z: Pick<AnrufZeileListe, "ergebnis" | "dauer_sekunden">): boolean {
  return !!z.ergebnis && GESPRAECH.has(z.ergebnis) && (z.dauer_sekunden ?? 0) > 0
}

export function berlinDatum(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(new Date(iso))
}

export function dauerText(sekunden: number | null | undefined): string {
  if (!sekunden) return "–"
  const m = Math.floor(sekunden / 60)
  const s = Math.round(sekunden % 60)
  return m ? `${m}:${String(s).padStart(2, "0")} Min.` : `${s} s`
}

export interface Kennzahlen {
  anrufe: number
  gespraeche: number
  quote: number // Gespräche / Anrufe in %
  profile: number
  mensch: number
  rueckrufe: number
  absagen: number // nicht auf Suche, kein Interesse, keine Anrufe mehr
  nichtErreicht: number
  mailbox: number
  fehler: number
  minuten: number // Gesprächsminuten gesamt
  dauerSchnitt: number // Sekunden je Gespräch
  proTag: { datum: string; gespraeche: number; ohne: number }[]
  proErgebnis: { ergebnis: string; anzahl: number }[]
}

// Abgeschlossene Anrufe (ohne freigegebene) im Zeitraum, nach deutschem Datum.
export function kennzahlen(zeilen: AnrufZeileListe[], range: DateRange): Kennzahlen {
  const fertig = zeilen.filter((z) => z.ergebnis && z.ergebnis !== "freigegeben" && berlinDatum(z.geholt_am) >= range.from && berlinDatum(z.geholt_am) <= range.to)
  const gespraeche = fertig.filter(istGespraech)
  const zaehle = (...e: string[]) => fertig.filter((z) => e.includes(z.ergebnis!)).length
  const sekunden = gespraeche.reduce((sum, z) => sum + (z.dauer_sekunden ?? 0), 0)

  const tage: string[] = []
  for (let d = range.from; d <= range.to && tage.length < 400; d = addDays(d, 1)) tage.push(d)
  const proTag = tage.map((datum) => {
    const anTag = fertig.filter((z) => berlinDatum(z.geholt_am) === datum)
    const g = anTag.filter(istGespraech).length
    return { datum, gespraeche: g, ohne: anTag.length - g }
  })

  const nachErgebnis = new Map<string, number>()
  for (const z of fertig) nachErgebnis.set(z.ergebnis!, (nachErgebnis.get(z.ergebnis!) ?? 0) + 1)

  return {
    anrufe: fertig.length,
    gespraeche: gespraeche.length,
    quote: fertig.length ? Math.round((gespraeche.length / fertig.length) * 100) : 0,
    profile: zaehle("profil_aufgenommen"),
    mensch: zaehle("mitarbeiter_gewuenscht"),
    rueckrufe: zaehle("rueckruf"),
    absagen: zaehle("nicht_auf_suche", "kein_interesse", "do_not_call"),
    nichtErreicht: zaehle("nicht_erreicht"),
    mailbox: zaehle("voicemail"),
    fehler: zaehle("fehler"),
    minuten: Math.round(sekunden / 60),
    dauerSchnitt: gespraeche.length ? Math.round(sekunden / gespraeche.length) : 0,
    proTag,
    proErgebnis: [...nachErgebnis].map(([ergebnis, anzahl]) => ({ ergebnis, anzahl })).sort((a, b) => b.anzahl - a.anzahl),
  }
}

// Beschriftungen der Profilfelder des Bots (Reihenfolge = Anzeige).
export const PROFIL_FELDER: [string, string][] = [
  ["plz", "PLZ"],
  ["wohnort", "Wohnort"],
  ["max_arbeitsweg", "Max. Arbeitsweg"],
  ["berufsbild", "Berufsbild"],
  ["ausbildung", "Abschluss"],
  ["berufserfahrung", "Berufserfahrung"],
  ["aktuelle_steuerkanzlei", "Aktuell in Kanzlei"],
  ["kanzleigroesse", "Kanzleigröße"],
  ["anzahl_ag_5_jahre", "Arbeitgeber (5 Jahre)"],
  ["werdegang", "Werdegang"],
  ["bevorzugter_bereich", "Schwerpunkt"],
  ["betreute_branchen", "Branchen"],
  ["datev_erfahrung", "DATEV / Software"],
  ["wochenstunden", "Stunden"],
  ["homeoffice", "Homeoffice"],
  ["gehaltsvorstellung", "Gehalt"],
  ["verfuegbar_ab", "Kündigungsfrist / Start"],
  ["wechselgrund", "Wechselgrund"],
  ["erwartungen_neuer_ag", "Erwartungen"],
  ["alter", "Alter"],
  ["sprachkenntnisse", "Sprachen"],
  ["weitere_bewerbungen", "Weitere Bewerbungen"],
  ["erreichbarkeit", "Erreichbarkeit"],
  ["rueckruf", "Rückruf"],
  ["offene_fragen", "Offen"],
]
