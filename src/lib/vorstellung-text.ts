// Konstanten zum Vorstellungsanruf (Paket 128) ohne Server-Abhängigkeiten - auch für
// Client-Komponenten. Ablauf: src/lib/vorstellung.ts.
export const VORSTELLUNG_AUFGABE = "Kandidat anrufen und Kanzlei vorstellen"
export const MAX_VERSUCHE = 3

export type VorstellungErgebnis = "interesse" | "kein_interesse" | "nicht_erreicht"
