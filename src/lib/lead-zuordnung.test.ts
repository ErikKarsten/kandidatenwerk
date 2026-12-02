import { describe, expect, it } from "vitest"
import { berufsbildAusFormular, kampagneFuerLead } from "./lead-zuordnung"

describe("berufsbildAusFormular", () => {
  it("erkennt die Kürzel aus Formularnamen", () => {
    expect(berufsbildAusFormular("Roggel Steuerberatung - SB")).toBe("steuerberater")
    expect(berufsbildAusFormular("Roggel Steuerberatung - LBH")).toBe("lohnbuchhalter")
    expect(berufsbildAusFormular("Schmitt & Bruckbauer - SSFW")).toBe("steuerfachwirt")
    expect(berufsbildAusFormular("Friebe, Prinz & Partner - SFA - Olpe")).toBe("steuerfachangestellte")
    expect(berufsbildAusFormular("Steuerfachangestellte (mIwId) in Berlin")).toBe("steuerfachangestellte")
  })

  it("liefert null ohne erkennbares Berufsbild", () => {
    expect(berufsbildAusFormular("Voigt & Scheuerle")).toBeNull()
    expect(berufsbildAusFormular("Mandantengewinnung ab 29 oktober 2026")).toBeNull()
  })
})

describe("kampagneFuerLead über den Seitennamen", () => {
  // Kleine Attrappe: clients per ilike auf den Namen, campaigns per client_id; alles andere leer.
  const KUNDEN = [
    { id: "mehl", name: "Steuerberatung MPS / Thomas Mehl" },
    { id: "stupp", name: "Thomas Stupp Steuerberater" },
    { id: "zentgraf", name: "Thomas Zentgraf" },
  ]
  const KAMPAGNEN = [
    { id: "k-mehl", title: "Steuerfachangestellte*r", status: "active", kind: "kanzlei", client_id: "mehl", agency_id: "a", meta_form_id: "f-alt", berufsbild: "steuerfachangestellte" },
    { id: "k-stupp", title: "Steuerfachangestellte*r", status: "active", kind: "kanzlei", client_id: "stupp", agency_id: "a", meta_form_id: "f-alt2", berufsbild: "steuerfachangestellte" },
  ]
  function db() {
    return {
      from(table: string) {
        const filter: Record<string, string> = {}
        let muster: string | null = null
        const q: Record<string, unknown> = {}
        for (const m of ["select", "neq", "not", "in", "order", "is", "update"]) q[m] = () => q
        q.eq = (spalte: string, wert: string) => ((filter[spalte] = wert), q)
        q.ilike = (_: string, m: string) => ((muster = m.replaceAll("%", "").toLowerCase()), q)
        q.then = (fertig: (r: unknown) => void) => {
          if (table === "clients") return fertig({ data: KUNDEN.filter((k) => !muster || k.name.toLowerCase().includes(muster)) })
          if (table === "campaigns" && filter.client_id) return fertig({ data: KAMPAGNEN.filter((k) => k.client_id === filter.client_id) })
          return fertig({ data: [] })
        }
        return q
      },
    } as never
  }

  it("findet die Kanzlei über das zweite Wort, wenn das erste mehrdeutig ist", async () => {
    const r = await kampagneFuerLead(db(), { formId: "f", formName: "Thomas Mehl -SFA", metaCampaignId: null, seite: { name: "Thomas Mehl Steuerberatung", formIds: [] } })
    expect(r && r !== "ignoriert" ? r.kampagne.id : r).toBe("k-mehl")
  })

  it("bleibt offen, wenn der Seitenname mehrdeutig ist", async () => {
    const r = await kampagneFuerLead(db(), { formId: "f", formName: "Thomas SFA", metaCampaignId: null, seite: { name: "Thomas Steuerberatung", formIds: [] } })
    expect(r).toBeNull()
  })
})
