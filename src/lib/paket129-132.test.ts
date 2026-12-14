import { describe, expect, it } from "vitest"
import { buildBeschreibungPrompt, cleanBeschreibung, maskKontakt } from "./beschreibung-formatieren"
import { isRolle, kamAuswahl, rolleLabel } from "./teams"

describe("Rollen im Team", () => {
  const team = [
    { id: "a", full_name: "A", rollen: ["vertrieb"] },
    { id: "b", full_name: "B", rollen: ["key_account_manager", "vertrieb"] },
    { id: "c", full_name: "C", rollen: [] },
  ]

  it("KAM-Auswahl zeigt nur Key Account Manager", () => {
    expect(kamAuswahl(team, null).map((t) => t.id)).toEqual(["b"])
  })

  it("der eingetragene KAM bleibt wählbar, auch ohne Rolle", () => {
    expect(kamAuswahl(team, "c").map((t) => t.id)).toEqual(["b", "c"])
  })

  it("ohne jeden Key Account Manager alle zeigen", () => {
    expect(kamAuswahl(team.filter((t) => t.id !== "b"), null)).toHaveLength(2)
  })

  it("kennt die vier Rollen", () => {
    expect(["vertrieb", "key_account_manager", "recruiter", "backoffice"].every(isRolle)).toBe(true)
    expect(isRolle("admin")).toBe(false)
    expect(rolleLabel("backoffice")).toBe("Backoffice")
  })
})

describe("Beschreibung formatieren", () => {
  it("schickt keine Kontaktdaten an die KI", () => {
    const p = buildBeschreibungPrompt("Erreichbar unter 0171 1234567 oder max@example.de, sucht Teilzeit", "Steuerfachangestellte", 2026)
    expect(p).not.toContain("0171")
    expect(p).not.toContain("max@example.de")
    expect(p).toContain("sucht Teilzeit")
    expect(p).toContain("2016 bis heute")
    expect(p).toContain("Werdegang (letzte 10 Jahre)")
  })

  it("räumt Markdown und Aufzählungszeichen auf", () => {
    expect(cleanBeschreibung("## Beschreibung:\n• **Teilzeit**\n\n\n\nSonstiges\n* Auto")).toBe("Beschreibung\n- Teilzeit\n\nSonstiges\n- Auto")
  })

  it("maskiert E-Mail und Telefon", () => {
    expect(maskKontakt("a@b.de +49 171 1234567")).toBe("[E-Mail] [Telefon]")
  })
})

describe("Wohngebiets-PLZ (Paket 132)", async () => {
  const { istWohnPlz, nearestPlz, plzWithin, geocodePlz } = await import("./geocode-plz")
  const { pickSamplePeople } = await import("./sample-candidates")

  it("Postfach-PLZ zählen nicht als Wohnort, bleiben aber geocodierbar", () => {
    expect(istWohnPlz("80240")).toBe(false)
    expect(istWohnPlz("81539")).toBe(true)
    expect(geocodePlz("80240")).not.toBeNull()
  })

  it("Umkreis und nächste PLZ liefern nur Wohngebiete", () => {
    const m = geocodePlz("80331")!
    expect(plzWithin(m.lat, m.lng, 15).every(istWohnPlz)).toBe(true)
    const p = geocodePlz("80240")!
    expect(istWohnPlz(nearestPlz(p.lat, p.lng))).toBe(true)
  })

  it("Musterdatensätze bekommen auch bei einer Postfach-PLZ nur Wohngebiets-PLZ", () => {
    let seed = 1
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    for (const plz of ["80240", "80331", "10117"]) {
      expect(pickSamplePeople(plz, {}, random).every((p) => istWohnPlz(p.plz))).toBe(true)
    }
  })
})
