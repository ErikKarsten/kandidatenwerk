import { describe, expect, it } from "vitest"
import { naechsterWerktag } from "./vorstellung"
import { INTERNE_ZUORDNUNG_FILTER, KANZLEI_ASSIGNMENT_STATUS_OPTIONS, PORTAL_ASSIGNMENT_STATUS_VALUES, istInterneZuordnung, waehlbareZuordnungsStatus } from "./assignment-status"

describe("Vorstellung vor der Weitergabe (Paket 128)", () => {
  it("schiebt „nicht erreicht“ auf den nächsten Werktag", () => {
    expect(naechsterWerktag("2026-12-14")).toBe("2026-12-15") // Mo → Di
    expect(naechsterWerktag("2026-12-18")).toBe("2026-12-21") // Fr → Mo
    expect(naechsterWerktag("2026-12-19")).toBe("2026-12-21") // Sa → Mo
  })

  it("hält die internen Status aus Portal und Kanzlei-Auswahl heraus", () => {
    expect(istInterneZuordnung("vorstellen")).toBe(true)
    expect(istInterneZuordnung("nicht_vermittelt")).toBe(true)
    expect(istInterneZuordnung("inbox")).toBe(false)
    expect(KANZLEI_ASSIGNMENT_STATUS_OPTIONS.map((o) => o.value)).not.toContain("vorstellen")
    expect(PORTAL_ASSIGNMENT_STATUS_VALUES).not.toContain("nicht_vermittelt")
    expect(INTERNE_ZUORDNUNG_FILTER).toBe("(vorstellen,nicht_vermittelt)")
  })

  it("bietet aus der Vorstellung nur Weitergeben oder Absagen an", () => {
    expect(waehlbareZuordnungsStatus("vorstellen").map((o) => o.value)).toEqual(["vorstellen", "inbox", "nicht_vermittelt"])
    expect(waehlbareZuordnungsStatus("nicht_vermittelt").map((o) => o.value)).toEqual(["nicht_vermittelt", "inbox"])
    expect(waehlbareZuordnungsStatus("kontakt").map((o) => o.value)).toEqual(["inbox", "kontakt", "vg", "ja", "nein", "abgesagt"])
  })
})
