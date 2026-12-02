import { describe, expect, it } from "vitest"
import { dauerText, kennzahlen, type AnrufZeileListe } from "./bewerbertelefonie"
import { transkriptBereinigen } from "./ki-anrufe"

const z = (geholt: string, ergebnis: string | null, dauer: number | null = null): AnrufZeileListe => ({
  id: geholt + ergebnis,
  candidate_id: "k",
  versuch: 1,
  geholt_am: geholt,
  beendet_am: ergebnis ? geholt : null,
  ergebnis,
  dauer_sekunden: dauer,
  zusammenfassung: null,
  stimme: null,
  aufnahme_pfad: null,
  rueckruf_um: null,
})

describe("Bewerbertelefonie: Kennzahlen (Paket 119)", () => {
  it("zählt Anrufe, Gespräche, Dauer und Ergebnisse je deutschem Tag", () => {
    const k = kennzahlen(
      [
        z("2026-12-01T09:00:00Z", "profil_aufgenommen", 300),
        z("2026-12-01T10:00:00Z", "voicemail", 0),
        z("2026-12-01T23:30:00Z", "mitarbeiter_gewuenscht", 60), // 02.12. in Berlin
        z("2026-12-02T08:00:00Z", "nicht_erreicht"),
        z("2026-12-02T08:05:00Z", "freigegeben"),
        z("2026-12-02T08:10:00Z", null),
        z("2026-11-29T08:00:00Z", "profil_aufgenommen", 999), // außerhalb
      ],
      { from: "2026-12-01", to: "2026-12-02" }
    )
    expect(k).toMatchObject({ anrufe: 4, gespraeche: 2, quote: 50, profile: 1, mensch: 1, mailbox: 1, nichtErreicht: 1, minuten: 6, dauerSchnitt: 180 })
    expect(k.proTag).toEqual([
      { datum: "2026-12-01", gespraeche: 1, ohne: 1 },
      { datum: "2026-12-02", gespraeche: 1, ohne: 1 },
    ])
    expect(k.proErgebnis[0].anzahl).toBe(1)
  })

  it("schreibt Dauern lesbar", () => {
    expect(dauerText(0)).toBe("–")
    expect(dauerText(42)).toBe("42 s")
    expect(dauerText(185)).toBe("3:05 Min.")
  })

  it("übernimmt aus der Mitschrift nur Sprecher, Text und Zeit", () => {
    expect(transkriptBereinigen([{ speaker: "bot", text: " Hallo ", startMs: 10 }, { speaker: "x" as never, text: "?" }, { speaker: "lead", text: "" }])).toEqual([{ speaker: "bot", text: "Hallo", startMs: 10 }])
    expect(transkriptBereinigen(null)).toBeNull()
  })
})
