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
