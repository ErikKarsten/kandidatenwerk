import { describe, expect, it } from "vitest"
import { processMetaLead } from "@/lib/meta-leads-sync-shared"

// Paket 81: Meta-Testleads werden nie als Kandidat angelegt (auch nicht im 30-Minuten-Abgleich).
describe("Meta-Testleads", () => {
  it("legt für einen Testlead keinen Kandidaten an", async () => {
    const inserts: string[] = []
    const db = {
      from(table: string) {
        const q: Record<string, unknown> = {}
        for (const m of ["select", "eq"]) q[m] = () => q
        q.maybeSingle = async () => ({ data: null, error: null })
        q.insert = () => {
          inserts.push(table)
          return q
        }
        return q
      },
    } as never
    const lead = {
      id: "1",
      created_time: "2026-10-22T13:05:00+0000",
      field_data: [
        { name: "vollständiger_name", values: ["<test lead: dummy data for vollständiger_name>"] },
        { name: "e-mail-adresse", values: ["test@meta.com"] },
      ],
    }
    await expect(processMetaLead(db, { id: "c", title: "Stfa", client_id: "k", kind: "kanzlei" }, lead)).resolves.toEqual({ status: "test_lead" })
    expect(inserts).toEqual([])
  })
})

// Paket 121: Meta lässt bei unbeantworteten Fragen „values“ weg - der Import darf daran nicht scheitern.
describe("isMetaTestLead", () => {
  it("verträgt Felder ohne Antwort", async () => {
    const { isMetaTestLead } = await import("@/lib/meta-ads-client")
    expect(isMetaTestLead({ id: "2", created_time: "", field_data: [{ name: "frage" }, { name: "e-mail-adresse", values: ["a@b.de"] }] })).toBe(false)
  })
})

// Paket 122: Wer sich über eine andere Kampagne erneut bewirbt, landet dort als neuer Kandidat.
describe("Erneute Bewerbung", () => {
  function db(vorhanden: { id: string; campaign_id: string | null }[]) {
    const inserts: { table: string; row: unknown }[] = []
    const updates: string[] = []
    return {
      inserts,
      updates,
      from(table: string) {
        const q: Record<string, unknown> = {}
        for (const m of ["select", "eq", "order", "limit", "not", "in", "is"]) q[m] = () => q
        q.maybeSingle = async () => ({ data: table === "campaigns" ? { title: "Alte Kampagne" } : null, error: null })
        q.single = async () => ({ data: { id: "neu" }, error: null })
        q.insert = (row: unknown) => (inserts.push({ table, row }), q)
        q.update = () => (updates.push(table), q)
        q.then = (fertig: (r: unknown) => void) =>
          fertig({ data: table === "candidates" ? vorhanden.map((v) => ({ ...v, meta_lead_id: "alt", status: "vorqualifiziert", created_at: "2026-11-09T11:29:49Z" })) : [], error: null })
        return q
      },
    }
  }
  const lead = {
    id: "2",
    created_time: "2026-11-01T08:00:00+0000",
    field_data: [
      { name: "full_name", values: ["Max Muster"] },
      { name: "email", values: ["max@example.de"] },
    ],
  }
  const kampagne = { id: "grone", title: "Steuerfachangestellte*r Emden", client_id: "k", kind: "kanzlei" }

  it("legt bei anderer Kampagne einen neuen Kandidaten an und vermerkt es bei beiden", async () => {
    const d = db([{ id: "alt", campaign_id: "voigt" }])
    await expect(processMetaLead(d as never, kampagne, lead)).resolves.toEqual({ status: "created", candidateId: "neu" })
    expect(d.inserts.filter((i) => i.table === "candidates")).toHaveLength(1)
    const notizen = d.inserts.filter((i) => i.table === "candidate_history").flatMap((i) => (Array.isArray(i.row) ? i.row : [i.row])) as { candidate_id: string; content: string }[]
    expect(notizen.some((n) => n.candidate_id === "alt" && n.content.includes("Erneut beworben"))).toBe(true)
    expect(notizen.some((n) => n.candidate_id === "neu" && n.content.includes("Erneute Bewerbung"))).toBe(true)
  })

  it("legt keinen zweiten Eintrag an, wenn die Person schon in dieser Kampagne steht", async () => {
    const d = db([{ id: "alt", campaign_id: "voigt" }, { id: "da", campaign_id: "grone" }])
    await expect(processMetaLead(d as never, kampagne, lead)).resolves.toEqual({ status: "linked_existing", candidateId: "da" })
    expect(d.inserts.filter((i) => i.table === "candidates")).toHaveLength(0)
  })

  it("übernimmt einen Kandidaten ohne Kampagne in die Kanzlei-Kampagne (wie bisher)", async () => {
    const d = db([{ id: "pool", campaign_id: null }])
    await expect(processMetaLead(d as never, kampagne, lead)).resolves.toEqual({ status: "linked_existing", candidateId: "pool" })
    expect(d.inserts.filter((i) => i.table === "candidates")).toHaveLength(0)
  })
})
