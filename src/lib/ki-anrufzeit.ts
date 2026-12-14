// Anrufzeit der Bewerbertelefonie (deutsche Zeit). Paket 127 (Noah, 14.12.2026): auch am Wochenende,
// dann aber nur 10–15 Uhr. Eigene Datei ohne Datenbank-Importe, damit auch die Oberfläche sie nutzen kann.
export const ANRUFZEIT_TEXT = "Mo–Fr 9–19 Uhr, Sa–So 10–15 Uhr"

export function inAnrufzeit(now: Date = new Date()): boolean {
  const teile = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", weekday: "short", hour: "2-digit", hour12: false }).formatToParts(now)
  const tag = teile.find((t) => t.type === "weekday")?.value
  const stunde = Number(teile.find((t) => t.type === "hour")?.value)
  return tag === "Sat" || tag === "Sun" ? stunde >= 10 && stunde < 15 : stunde >= 9 && stunde < 19
}
