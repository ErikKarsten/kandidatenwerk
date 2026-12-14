// Einzige Quelle für den Status einer Zuordnung Kandidat -> Kunde (client_assignments.status).
// Seit Paket 15 (T-71) überall gleich benannt - Backend, Kundenportal, Verlauf, Mails:
// Neu, In Kontakt (Paket 106), Vorstellungsgespräch, Eingestellt, Abgelehnt, Bewerber hat abgesagt (Paket 100).
// Der Kunde setzt im Portal alle außer "Neu" (RLS-Policy "Kunde aendert Status der eigenen
// aktiven Zuordnung"). "Abgelehnt" = die Kanzlei sagt ab, "Bewerber hat abgesagt" = der
// Kandidat sagt ab.
export const ASSIGNMENT_STATUS_OPTIONS = [
  { value: "inbox", label: "Neu", bg: "#4ba3c318", text: "#0e7490" },
  { value: "kontakt", label: "In Kontakt", bg: "#7c3aed18", text: "#6d28d9" },
  { value: "vg", label: "Vorstellungsgespräch", bg: "#1e56a018", text: "#1e56a0" },
  { value: "ja", label: "Eingestellt", bg: "#1a9a6a18", text: "#1a9a6a" },
  { value: "nein", label: "Abgelehnt", bg: "#9ca3af18", text: "#6b7280" },
  { value: "abgesagt", label: "Bewerber hat abgesagt", bg: "#d9770618", text: "#b45309" },
  // Paket 128: nur intern, die Kanzlei sieht diese Zuordnungen nicht (RLS). Erst ruft das
  // Team den Kandidaten an und stellt ihm die Kanzlei vor.
  { value: "vorstellen", label: "Vorstellung offen", bg: "#ca8a0418", text: "#a16207" },
  { value: "nicht_vermittelt", label: "Wollte nicht vermittelt werden", bg: "#9ca3af18", text: "#4b5563" },
] as const

export type AssignmentStatusValue = (typeof ASSIGNMENT_STATUS_OPTIONS)[number]["value"]

// Interne Zwischenstände vor der Weitergabe (Paket 128) - im Portal unsichtbar.
export const VORSTELLUNG_STATUS = "vorstellen"
export const NICHT_VERMITTELT_STATUS = "nicht_vermittelt"
export const INTERNE_ZUORDNUNG_STATUS: readonly string[] = [VORSTELLUNG_STATUS, NICHT_VERMITTELT_STATUS]
// Für PostgREST-Filter: .not("status", "in", INTERNE_ZUORDNUNG_FILTER)
export const INTERNE_ZUORDNUNG_FILTER = `(${INTERNE_ZUORDNUNG_STATUS.join(",")})`

export function istInterneZuordnung(status: string): boolean {
  return INTERNE_ZUORDNUNG_STATUS.includes(status)
}

// Status, die die Kanzlei kennt (Portal-Zählungen).
export const KANZLEI_ASSIGNMENT_STATUS_OPTIONS = ASSIGNMENT_STATUS_OPTIONS.filter((o) => !istInterneZuordnung(o.value))

// Auswahl im Backend (Paket 128): Aus der Vorstellung heraus nur weitergeben oder absagen,
// "nicht vermittelt" lässt sich nur noch nachträglich weitergeben; in die internen Status
// springt man von Hand nicht zurück.
export function waehlbareZuordnungsStatus(current: string): { value: string; label: string }[] {
  if (current === VORSTELLUNG_STATUS) {
    return [
      { value: VORSTELLUNG_STATUS, label: "Vorstellung offen" },
      { value: "inbox", label: "Hat Interesse – an Kanzlei geben" },
      { value: NICHT_VERMITTELT_STATUS, label: "Wollte nicht vermittelt werden" },
    ]
  }
  if (current === NICHT_VERMITTELT_STATUS) {
    return [
      { value: NICHT_VERMITTELT_STATUS, label: "Wollte nicht vermittelt werden" },
      { value: "inbox", label: "Doch an Kanzlei geben" },
    ]
  }
  return KANZLEI_ASSIGNMENT_STATUS_OPTIONS.map((o) => ({ value: o.value, label: o.label }))
}

// Werte, die der Kunde selbst setzen darf.
export const PORTAL_ASSIGNMENT_STATUS_VALUES: readonly string[] = ["kontakt", "vg", "ja", "nein", "abgesagt"]

export function assignmentStatusLabel(status: string): { label: string; bg: string; text: string } {
  const opt = ASSIGNMENT_STATUS_OPTIONS.find((o) => o.value === status)
  return opt ? { label: opt.label, bg: opt.bg, text: opt.text } : { label: status, bg: "#9ca3af18", text: "#6b7280" }
}
