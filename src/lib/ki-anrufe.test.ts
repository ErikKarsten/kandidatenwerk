import { describe, expect, it } from "vitest"
import { ABSTAND_MS, faelligkeit, inAnrufzeit, pruefeEingabe, SPERRE_MS, telefonE164, type AnrufZeile } from "./ki-anrufe"
import { buildPruefungHtml } from "./cron/ki-pruefung"

const NOW = Date.parse("2026-12-02T10:00:00Z")
const zeile = (stundenHer: number, ergebnis: string | null, extra: Partial<AnrufZeile> = {}): AnrufZeile => ({
  candidate_id: "k1",
  geholt_am: new Date(NOW - stundenHer * 3600_000).toISOString(),
  beendet_am: ergebnis ? new Date(NOW - stundenHer * 3600_000 + 60_000).toISOString() : null,
  ergebnis,
  rueckruf_um: null,
  ...extra,
})

describe("KI-Anrufe: Warteschlange (Paket 118)", () => {
  it("ruft neue Kandidaten zuerst an, die neuesten vorn", () => {
    expect(faelligkeit([], NOW, NOW - 1000)).toEqual({ prio: 1, versuch: 1, sortierung: -(NOW - 1000) })
  })

  it("wartet einen Tag zwischen Versuchen und hört nach drei Versuchen ohne Erfolg auf", () => {
    expect(faelligkeit([zeile(2, "voicemail")], NOW, 0)).toBeNull()
    expect(faelligkeit([zeile(ABSTAND_MS / 3600_000 + 1, "voicemail")], NOW, 0)).toMatchObject({ prio: 2, versuch: 2 })
    expect(faelligkeit([zeile(100, "voicemail"), zeile(60, "nicht_erreicht"), zeile(30, "fehler")], NOW, 0)).toBeNull()
  })

  it("zählt freigegebene Anrufe nicht und sperrt laufende", () => {
    expect(faelligkeit([zeile(1, "freigegeben")], NOW, 0)).toMatchObject({ prio: 1, versuch: 1 })
    expect(faelligkeit([zeile(SPERRE_MS / 3600_000 / 2, null)], NOW, 0)).toBeNull()
  })

  it("ruft nach einem Gespräch oder dem Wunsch nach einer Kollegin nie wieder an", () => {
    for (const e of ["profil_aufgenommen", "mitarbeiter_gewuenscht", "do_not_call", "kein_interesse"]) {
      expect(faelligkeit([zeile(500, e)], NOW, 0)).toBeNull()
    }
  })

  it("holt vereinbarte Rückrufe zur vereinbarten Zeit vor allen anderen", () => {
    const um = new Date(NOW - 60_000).toISOString()
    expect(faelligkeit([zeile(3, "rueckruf", { rueckruf_um: um })], NOW, 0)).toEqual({ prio: 0, versuch: 2, sortierung: Date.parse(um) })
    expect(faelligkeit([zeile(3, "rueckruf", { rueckruf_um: new Date(NOW + 3600_000).toISOString() })], NOW, 0)).toBeNull()
  })

  it("ruft nur werktags von 9 bis 19 Uhr an", () => {
    expect(inAnrufzeit(new Date("2026-12-02T09:30:00Z"))).toBe(true) // Mi 10:30
    expect(inAnrufzeit(new Date("2026-12-02T18:30:00Z"))).toBe(false) // Mi 19:30
    expect(inAnrufzeit(new Date("2026-12-05T10:00:00Z"))).toBe(false) // Sa
  })

  it("bringt deutsche Telefonnummern ins Format +49", () => {
    expect(telefonE164("0152 / 123 456 78")).toBe("+4915212345678")
    expect(telefonE164("0049 30 1234567")).toBe("+49301234567")
    expect(telefonE164("4915212345678")).toBe("+4915212345678")
    expect(telefonE164("+43 660 1234567")).toBeNull()
    expect(telefonE164("123")).toBeNull()
  })

  it("prüft das gemeldete Ergebnis", () => {
    expect(pruefeEingabe({ ergebnis: "vorqualifiziert" })).toHaveProperty("error")
    expect(pruefeEingabe({ ergebnis: "rueckruf", rueckrufUm: "morgen" })).toHaveProperty("error")
    expect(pruefeEingabe({ ergebnis: "profil_aufgenommen", dauerSekunden: 240 })).toMatchObject({ ergebnis: "profil_aufgenommen" })
  })

  it("listet in der Mail alle Kandidaten in Prüfung mit Link", () => {
    const html = buildPruefungHtml([
      { id: "a1", name: "Inna <Test>", berufsbild: "steuerfachangestellte", seit: "2026-12-01T08:00:00Z", kiAnruf: true },
      { id: "b2", name: "Max Muster", berufsbild: null, seit: null, kiAnruf: false },
    ])
    expect(html).toContain("2 Kandidaten warten auf Prüfung")
    expect(html).toContain("/dashboard/candidates/a1")
    expect(html).toContain("Inna &lt;Test&gt;")
    expect(html).toContain("Steuerfachangestellte · KI-Anruf · seit 01.12.2026")
    expect(html).toContain("status=in_pruefung")
  })
})
