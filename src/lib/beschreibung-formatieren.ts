// "Text formatieren" im Beschreibungsfeld des Kandidaten (Paket 129): die KI bringt die
// gesammelten Notizen in eine feste Form - kurze Beschreibung in Stichpunkten, dann der
// Werdegang der letzten zehn Jahre. Das Ergebnis landet ungespeichert im Feld; gespeichert
// wird erst, wenn jemand es geprüft hat.
import { generateText } from "@/lib/llm"

export const BESCHREIBUNG_LIMIT = 12000

// Kontaktdaten gehen nicht an die KI (wie beim Werdegang) - sie stehen ohnehin in eigenen Feldern.
export function maskKontakt(text: string): string {
  return text.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[E-Mail]").replace(/(?:\+|\b0)\d[\d ()/-]{6,}\d/g, "[Telefon]")
}

export function buildBeschreibungPrompt(text: string, berufsbild: string | null, year = new Date().getFullYear()): string {
  return [
    `Bringe die folgenden Recruiter-Notizen zu einem Bewerber (Berufsbild: ${berufsbild ?? "unbekannt"}) in eine kurze, einheitliche Form.`,
    "",
    "Notizen:",
    maskKontakt(text.trim()).slice(0, BESCHREIBUNG_LIMIT),
    "",
    "Regeln:",
    "- Nur Fakten aus den Notizen verwenden. Nichts erfinden, nichts schönen, keine typischen Aufgaben ergänzen.",
    "- Keine Information weglassen, die für die Vermittlung wichtig ist (Wünsche, Gehalt, Arbeitszeit, Homeoffice, Wechselgrund, Kündigungsfrist, Verfügbarkeit, Mobilität, Software, Schwerpunkte, Abschlüsse, Sprachen).",
    "- Widersprechen sich Angaben, gilt die neuere (Einträge sind oft mit Datum versehen).",
    "- Kurz und knackig: Stichpunkte, keine ganzen Sätze, keine Wiederholungen.",
    `- Werdegang: nur die letzten zehn Jahre (${year - 10} bis heute), neueste Station zuerst, eine Zeile pro Station: Zeitraum · Position · Arbeitgeber. Zeiträume nur, wenn sie in den Notizen stehen oder sich eindeutig ergeben. Ältere Stationen weglassen. Gibt es keine Angaben zum Werdegang, steht dort "- keine Angaben".`,
    "- Was nirgends passt, aber wichtig ist, kommt unter \"Sonstiges\". Gibt es nichts, entfällt der Abschnitt.",
    "- Keine Kontaktdaten, keine Platzhalter wie [Telefon].",
    "",
    "Format (nur Text, kein Markdown, keine Einleitung, genau diese Überschriften):",
    "Beschreibung",
    "- Stichpunkt",
    "- Stichpunkt",
    "",
    "Werdegang (letzte 10 Jahre)",
    "- Zeitraum · Position · Arbeitgeber",
    "",
    "Sonstiges",
    "- Stichpunkt",
  ].join("\n")
}

// Markdown-Reste entfernen, Aufzählungszeichen vereinheitlichen, höchstens eine Leerzeile.
export function cleanBeschreibung(text: string): string {
  return text
    .replace(/\*\*/g, "")
    .replace(/^#+\s*/gm, "")
    .replace(/^\s*[•*–]\s+/gm, "- ")
    .replace(/^(Beschreibung|Werdegang \(letzte 10 Jahre\)|Sonstiges):\s*$/gm, "$1")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

export async function formatiereBeschreibung(text: string, berufsbild: string | null): Promise<string> {
  const out = await generateText({
    tier: "smart",
    system: "Du bist Recruiter für Steuerkanzleien und schreibst knappe, sachliche Kandidatenprofile auf Deutsch.",
    prompt: buildBeschreibungPrompt(text, berufsbild),
    maxTokens: 2000,
    timeoutMs: 90_000,
  })
  const clean = cleanBeschreibung(out)
  if (!clean) throw new Error("Die KI hat keinen Text geliefert.")
  return clean
}
