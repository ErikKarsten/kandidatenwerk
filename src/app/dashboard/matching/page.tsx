import type { SupabaseClient } from "@supabase/supabase-js"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { requireStaffUser } from "@/lib/auth-guards"
import { computeSuggestions, loadMatchingInput, pairKey } from "@/lib/matching-suggestions"
import { MatchingOverview, type MatchingTab, type MatchGroup } from "./matching-overview"
import type { AnrufItem, Kanzleivorstellung } from "./anrufen-liste"
import type { PruefItem, RueckrufItem } from "./pruef-listen"
import { VORSTELLUNG_STATUS } from "@/lib/assignment-status"
import { KOLLEGIN_AUFGABE_ENDE, VORSTELLUNG_AUFGABE } from "@/lib/vorstellung-text"
import { kandidatenInPruefung } from "@/lib/cron/ki-pruefung"

// Matching-Übersicht (Paket 96): vorqualifizierte Kandidaten, die zu einer Live-Kampagne im
// Umkreis passen und dieser Kanzlei noch nie zugeordnet waren. Wird bei jedem Aufruf neu
// berechnet; matching_suggestions liefert "neu seit der letzten Mail" und "Nicht vorschlagen".
// Paket 129: Reiter In Prüfung · Ohne Zuordnung · Vor Vermittlung · Rückruf gewünscht.

const TABS: MatchingTab[] = ["pruefung", "offen", "anrufen", "rueckruf"]

export default async function MatchingPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const sp = await searchParams
  const initialTab = TABS.find((t) => t === sp.tab) ?? "offen"
  const supabase = await createSupabaseServerClient()
  const staffError = await requireStaffUser(supabase)
  if (staffError) return <p className="p-8 text-sm text-gray-500">{staffError.error}</p>

  const [input, pruefKandidaten, { data: rueckrufRows }, { data: anrufRows }, { data: anrufTasks }] = await Promise.all([
    loadMatchingInput(supabase),
    kandidatenInPruefung(supabase as unknown as SupabaseClient).catch(() => []),
    supabase
      .from("tasks")
      .select("id, description, due_date, candidate_id, candidates(first_name, last_name, phone, status), assignee:profiles!tasks_assigned_to_fkey(full_name)")
      .like("title", `%${KOLLEGIN_AUFGABE_ENDE}`)
      .neq("status", "erledigt")
      .order("due_date", { ascending: true })
      .limit(500),
    // Paket 128: Zuordnungen, bei denen der Vorstellungsanruf noch aussteht.
    supabase
      .from("client_assignments")
      .select("id, candidate_id, client_id, campaign_id, created_at, vorstellung_versuche, candidates(first_name, last_name, phone, email, plz, berufsbild), clients(name), campaigns(title)")
      .eq("status", VORSTELLUNG_STATUS)
      .is("removed_at", null)
      .order("created_at", { ascending: true })
      .limit(500),
    supabase
      .from("tasks")
      .select("candidate_id, client_id, due_date, assignee:profiles!tasks_assigned_to_fkey(full_name)")
      .eq("title", VORSTELLUNG_AUFGABE)
      .neq("status", "erledigt")
      .limit(1000),
  ])

  const one = <T,>(rel: T | T[] | null | undefined): T | null => (Array.isArray(rel) ? rel[0] : rel) ?? null
  const taskByPair = new Map((anrufTasks ?? []).map((t) => [`${t.candidate_id}:${t.client_id}`, t]))
  const anrufen: AnrufItem[] = (anrufRows ?? []).map((a) => {
    const k = one(a.candidates as { first_name: string; last_name: string; phone: string | null; email: string | null; plz: string | null; berufsbild: string | null } | null)
    const task = taskByPair.get(`${a.candidate_id}:${a.client_id}`)
    return {
      assignmentId: a.id,
      candidateId: a.candidate_id,
      name: k ? `${k.first_name} ${k.last_name}`.trim() || "(ohne Namen)" : "(ohne Namen)",
      phone: k?.phone ?? null,
      email: k?.email ?? null,
      plz: k?.plz ?? null,
      berufsbild: k?.berufsbild ?? null,
      clientId: a.client_id,
      clientName: one(a.clients as { name: string } | null)?.name ?? "Kanzlei",
      campaignId: a.campaign_id,
      campaignTitle: one(a.campaigns as { title: string } | null)?.title ?? null,
      seit: a.created_at,
      versuche: a.vorstellung_versuche ?? 0,
      zustaendig: one(task?.assignee as { full_name: string | null } | null)?.full_name ?? null,
      faellig: task?.due_date ?? null,
      kanzlei: null,
    }
  })

  // Kanzleivorstellung zum Aufklappen (Paket 129): Kurzbeschreibung bzw. Intro, Benefits und
  // ein paar Eckdaten aus dem Kanzleiprofil - das Team muss beim Anruf nicht erst suchen.
  const clientIds = [...new Set(anrufen.map((a) => a.clientId))]
  if (clientIds.length > 0) {
    const { data: profile } = await supabase
      .from("client_profiles")
      .select("client_id, kurzbeschreibung, intro, benefits, kanzleistelle_benefits, mitarbeiterzahl, arbeitszeiten, homeoffice, website")
      .in("client_id", clientIds)
    const byClient = new Map<string, Kanzleivorstellung>()
    for (const p of profile ?? []) {
      const benefits = (p.kanzleistelle_benefits?.length ? p.kanzleistelle_benefits : p.benefits) ?? []
      const eckdaten = [
        p.mitarbeiterzahl ? `Mitarbeiter: ${p.mitarbeiterzahl}` : null,
        p.arbeitszeiten ? `Arbeitszeiten: ${p.arbeitszeiten}` : null,
        p.homeoffice ? `Homeoffice: ${p.homeoffice}` : null,
      ].filter((x): x is string => !!x)
      const v: Kanzleivorstellung = { kurz: p.kurzbeschreibung?.trim() || null, intro: p.intro?.trim() || null, benefits, eckdaten, website: p.website ?? null }
      if (v.kurz || v.intro || benefits.length > 0 || eckdaten.length > 0) byClient.set(p.client_id, v)
    }
    for (const a of anrufen) a.kanzlei = byClient.get(a.clientId) ?? null
  }

  // In Prüfung (Paket 129): Telefon/PLZ und die Zusammenfassung des letzten KI-Anrufs dazu.
  const pruefIds = pruefKandidaten.map((k) => k.id)
  const [{ data: pruefDetails }, { data: pruefAnrufe }] = await Promise.all([
        supabase.from("candidates").select("id, phone, email, plz").in("id", pruefIds),
        // ki_anrufe fehlt in den generierten Typen (wie in ki-anrufe.ts) - ungetypt lesen.
        (supabase as unknown as SupabaseClient)
          .from("ki_anrufe")
          .select("candidate_id, beendet_am, geholt_am, zusammenfassung")
          .in("candidate_id", pruefIds)
          .not("ergebnis", "is", null)
          .order("geholt_am", { ascending: false }),
      ])
  const detailById = new Map((pruefDetails ?? []).map((d) => [d.id, d]))
  const letzterAnruf = new Map<string, { am: string; zusammenfassung: string | null }>()
  for (const a of (pruefAnrufe ?? []) as { candidate_id: string | null; beendet_am: string | null; geholt_am: string; zusammenfassung: string | null }[]) {
    if (a.candidate_id && !letzterAnruf.has(a.candidate_id)) letzterAnruf.set(a.candidate_id, { am: a.beendet_am ?? a.geholt_am, zusammenfassung: a.zusammenfassung })
  }
  const pruefung: PruefItem[] = pruefKandidaten.map((k) => ({
    candidateId: k.id,
    name: k.name,
    phone: detailById.get(k.id)?.phone ?? null,
    email: detailById.get(k.id)?.email ?? null,
    plz: detailById.get(k.id)?.plz ?? null,
    berufsbild: k.berufsbild,
    seit: k.seit,
    kiAnruf: letzterAnruf.get(k.id) ?? null,
  }))

  // Rückruf gewünscht (Paket 129): offene Aufgaben aus dem KI-Anruf "lieber mit einem Menschen".
  const rueckruf: RueckrufItem[] = (rueckrufRows ?? []).map((t) => {
    const k = one(t.candidates as { first_name: string; last_name: string; phone: string | null; status: string } | null)
    const zeilen = (t.description ?? "").split("\n")
    const wunsch = zeilen.find((z) => z.startsWith("Gewünschte Zeit:"))?.replace("Gewünschte Zeit:", "").trim()
    return {
      taskId: t.id,
      candidateId: t.candidate_id,
      name: k ? `${k.first_name} ${k.last_name}`.trim() || "(ohne Namen)" : "(Kandidat gelöscht)",
      phone: k?.phone ?? null,
      status: k?.status ?? null,
      wunschzeit: wunsch && wunsch !== "nicht genannt" ? wunsch : null,
      // Erste Zeile (Standardsatz), Telefon und Wunschzeit stehen schon in der Zeile.
      details: zeilen.slice(1).filter((z) => !z.startsWith("Telefon:") && !z.startsWith("Gewünschte Zeit:")).join("\n").trim() || null,
      faellig: t.due_date,
      zustaendig: one(t.assignee as { full_name: string | null } | null)?.full_name ?? null,
    }
  })

  const pairs = computeSuggestions(input)
  const rowByKey = new Map(input.rows.map((r) => [pairKey(r.candidate_id, r.campaign_id), r]))
  const candidates = new Map(input.candidates.map((c) => [c.id, c]))
  const campaigns = new Map(input.campaigns.map((c) => [c.id, c]))

  // Laufende Zuordnungen bei anderen Kanzleien als Hinweis.
  const running = new Map<string, { clientName: string; status: string }[]>()
  for (const a of input.assignments) {
    if (a.removed_at) continue
    running.set(a.candidate_id, [...(running.get(a.candidate_id) ?? []), { clientName: input.clientNames.get(a.client_id) ?? "Kanzlei", status: a.status }])
  }

  const groups = new Map<string, MatchGroup>()
  for (const p of pairs) {
    const campaign = campaigns.get(p.campaignId)!
    const candidate = candidates.get(p.candidateId)!
    const row = rowByKey.get(pairKey(p.candidateId, p.campaignId))
    let group = groups.get(p.campaignId)
    if (!group) {
      group = {
        campaignId: campaign.id,
        campaignTitle: campaign.title,
        clientId: campaign.client_id!,
        clientName: input.liveClients.get(campaign.client_id!) ?? "Kanzlei",
        berufsbild: campaign.berufsbild,
        plz: campaign.plz,
        radiusKm: campaign.radius_km,
        items: [],
      }
      groups.set(p.campaignId, group)
    }
    group.items.push({
      candidateId: candidate.id,
      name: `${candidate.first_name} ${candidate.last_name}`.trim() || "(ohne Namen)",
      email: candidate.email,
      plz: candidate.plz,
      distanceKm: p.distanceKm,
      createdAt: candidate.created_at,
      source: candidate.source,
      // Noch in keiner Sammel-Mail (oder erst seit dem letzten stündlichen Abgleich da).
      isNew: !row?.notified_at,
      running: running.get(candidate.id) ?? [],
    })
  }
  for (const g of groups.values()) g.items.sort((a, b) => Number(b.isNew) - Number(a.isNew) || a.distanceKm - b.distanceKm)
  const sortedGroups = [...groups.values()].sort((a, b) => a.clientName.localeCompare(b.clientName, "de") || a.campaignTitle.localeCompare(b.campaignTitle, "de"))

  return (
    <div className="flex flex-col gap-6 p-4 sm:p-8" style={{ backgroundColor: "#f0f4f8", minHeight: "100%" }}>
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Matching</h1>
        <p className="mt-1 text-sm text-gray-500">
          Alles vor der Vermittlung an einem Ort: Kandidaten in Prüfung, passende Kandidaten ohne Zuordnung, Vorstellungsanrufe vor der Weitergabe
          an die Kanzlei und Bewerber, die lieber mit einem Menschen sprechen möchten.
        </p>
      </div>
      <MatchingOverview key={initialTab} initialTab={initialTab} groups={sortedGroups} anrufen={anrufen} pruefung={pruefung} rueckruf={rueckruf} />
    </div>
  )
}
