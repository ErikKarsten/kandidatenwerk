// Konstanten zum Vorstellungsanruf (Paket 128) ohne Server-Abhängigkeiten - auch für
// Client-Komponenten. Ablauf: src/lib/vorstellung.ts.
export const VORSTELLUNG_AUFGABE = "Kandidat anrufen und Kanzlei vorstellen"
export const MAX_VERSUCHE = 3

export type VorstellungErgebnis = "interesse" | "kein_interesse" | "nicht_erreicht"

// Aufgabe aus dem KI-Anruf, wenn jemand lieber mit einem Menschen spricht (Paket 118); Matching
// → „Rückruf gewünscht“ sucht die offenen Aufgaben über dieses Titel-Ende (Paket 129).
export const KOLLEGIN_AUFGABE_ENDE = "möchte mit einer Kollegin sprechen"
