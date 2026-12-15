// Paket 133: reine Namens-/Formular-Regeln für Meta-Kampagnen, ohne Abhängigkeiten.
// Lagen vorher in meta-campaigns-parse.ts, das geocode-plz.ts (PLZ-Tabelle, 10.000
// Einträge) importiert - darüber landete die Tabelle im Browser-Code von Kandidaten-,
// Kampagnen- und Kartenseite.

// Nur Kampagnen, deren Name mit "KS24" BEGINNT, werden importiert und ausgewertet
// (Paket 14, T-64; seit Paket 18 als Präfix) - die übrigen Kampagnen im Werbekonto sind
// kanzleieigene Anzeigen, deren Leads nicht über Kandidatenwerk laufen. Tolerant gegenüber
// "KS 24" / "ks-24".
export function isKs24Campaign(name: string | null | undefined): boolean {
  return /^\s*ks[\s-]?24\b/i.test(name ?? "")
}

// Lead-Formular einer eigenen Meta-Kampagne wählbar (Paket 80): aktiv - ohne Zugriff auf
// die Seite kennen wir den Status nicht, dann unter Vorbehalt.
export function isSelectableForm(f: { accessible: boolean; formStatus: string | null }): boolean {
  return !f.accessible || !f.formStatus || f.formStatus === "ACTIVE"
}
