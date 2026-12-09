import { describe, expect, it } from "vitest"
import { istLeer, systemberichtBetreff, systemberichtHtml, type Systembericht } from "./systembericht"

const leer: Systembericht = { cronVerspaetet: [], cronFehler: [], neueDubletten: { kunden: 0, kandidaten: 0 } }

describe("Systembericht", () => {
  it("ist ohne Befund leer - dann geht keine Mail raus", () => {
    expect(istLeer(leer)).toBe(true)
    expect(istLeer({ ...leer, neueDubletten: { kunden: 0, kandidaten: 1 } })).toBe(false)
  })

  it("fasst Cron-Hinweise und Dubletten in einem Betreff zusammen", () => {
    const b: Systembericht = {
      cronVerspaetet: ["sync-kanzleistelle: zuletzt erfolgreich vor 3 Std. (erwartet höchstens 180 Min.)"],
      cronFehler: [{ titel: "Cronjob „setting-bda“ schlägt fehl", anzahl: 4, zuletzt: "2026-12-07T12:00:00Z", beschreibung: "4× <Fehler>" }],
      neueDubletten: { kunden: 1, kandidaten: 2 },
    }
    expect(systemberichtBetreff(b)).toBe("Kandidatenwerk-Systembericht: 2 Cron-Hinweise, 3 neue Dubletten")
    const html = systemberichtHtml(b, "https://kw.test")
    expect(html).toContain("setting-bda")
    expect(html).toContain("&lt;Fehler&gt;")
    expect(html).toContain("https://kw.test/dashboard/fehlermeldungen?bereich=dubletten")
  })
})
