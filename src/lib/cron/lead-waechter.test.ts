import { describe, expect, it } from "vitest"
import { leadWaechter } from "./lead-waechter"
import type { MetaLead } from "@/lib/meta-ads-client"

const JETZT = Date.parse("2026-12-08T03:00:00Z")
const vorStunden = (h: number) => new Date(JETZT - h * 3_600_000).toISOString()
const lead = (id: string, email: string | null, stundenAlt = 10, extra: Partial<MetaLead> = {}): MetaLead => ({
  id,
  created_time: vorStunden(stundenAlt),
  field_data: [
    { name: "full_name", values: ["Max Muster"] },
    ...(email ? [{ name: "email", values: [email] }] : []),
  ],
  ...extra,
})

const KAMPAGNEN = [
  { id: "k1", title: "KS24 - Region Test", status: "active", kind: "lead", client_id: null, agency_id: "a", meta_form_id: "f1", berufsbild: null },
]
const KANDIDATEN = [
  { meta_lead_id: "bekannt", email: "a@example.com", campaign_id: "k1" },
  { meta_lead_id: "alt", email: "gleiche-kampagne@example.com", campaign_id: "k1" },
  { meta_lead_id: "alt2", email: "andere-kampagne@example.com", campaign_id: "k9" },
]

// Kleine Attrappe: nur die Abfragen, die Wächter und Zuordnung stellen.
function db() {
  return {
    from(table: string) {
      const filter: Record<string, unknown> = {}
      const q: Record<string, unknown> = {}
      for (const m of ["select", "not", "order", "limit", "neq", "is"]) q[m] = () => q
      q.eq = (spalte: string, wert: unknown) => ((filter[spalte] = wert), q)
      q.in = (spalte: string, werte: unknown[]) => ((filter[spalte] = werte), q)
      q.ilike = (spalte: string, wert: string) => ((filter[spalte] = wert.replace(/\\(.)/g, "$1")), q)
      q.then = (fertig: (r: unknown) => void) => {
        if (table === "campaigns") {
          if (filter.meta_form_id) return fertig({ data: KAMPAGNEN.filter((k) => k.meta_form_id === filter.meta_form_id) })
          if (filter.meta_campaign_id) return fertig({ data: [] })
          return fertig({ data: KAMPAGNEN.map((k) => ({ meta_form_id: k.meta_form_id })) })
        }
        if (table === "candidates" && filter.meta_lead_id) return fertig({ data: KANDIDATEN.filter((c) => (filter.meta_lead_id as string[]).includes(c.meta_lead_id)) })
        if (table === "candidates" && filter.email) return fertig({ data: KANDIDATEN.filter((c) => c.email === filter.email) })
        return fertig({ data: [] })
      }
      return q
    },
  } as never
}

function quellen(leads: Record<string, MetaLead[]>) {
  const formulare = new Map([
    ["f1", { name: "Region Test", status: "ACTIVE", pageId: "p1", pageName: "Kanzleistelle24", accessToken: "t" }],
    ["f-ohne", { name: "Unbekannt", status: "ACTIVE", pageId: "p2", pageName: "Irgendwer", accessToken: "t" }],
  ])
  return { formulare: async () => formulare, leads: async (formId: string) => leads[formId] ?? [] }
}

describe("leadWaechter", () => {
  it("meldet nur Leads, die wirklich fehlen", async () => {
    const r = await leadWaechter(db(), {
      jetzt: JETZT,
      quellen: quellen({
        f1: [
          lead("bekannt", "a@example.com"),
          lead("zweitbewerbung", "gleiche-kampagne@example.com"),
          lead("andere-kampagne", "andere-kampagne@example.com"),
          lead("verloren", "neu@example.com"),
          lead("ohne-mail", null),
          lead("frisch", "frisch@example.com", 1),
          lead("test", "x@example.com", 10, { field_data: [{ name: "email", values: ["dummy data for email"] }] }),
        ],
        "f-ohne": [lead("ohne-kampagne", "o@example.com")],
      }),
    })
    expect(r.fehlend.map((f) => [f.leadId, f.grund])).toEqual([
      ["andere-kampagne", "Person schon bekannt, Bewerbung über diese Kampagne fehlt"],
      ["verloren", "fehlt in Kandidatenwerk"],
      ["ohne-mail", "ohne E-Mail-Adresse, nicht importiert"],
    ])
    expect(r.fehlend[0]).toMatchObject({ kampagne: "KS24 - Region Test", pageName: "Kanzleistelle24", name: "Max Muster" })
    expect(r.leadsGeprueft).toBe(6)
  })

  it("merkt sich Formulare, die Meta nicht herausgibt", async () => {
    const r = await leadWaechter(db(), {
      jetzt: JETZT,
      quellen: { ...quellen({}), leads: async () => Promise.reject(new Error("(#17) User request limit reached")) },
    })
    expect(r.errors).toHaveLength(2)
    expect(r.fehlend).toEqual([])
  })
})
