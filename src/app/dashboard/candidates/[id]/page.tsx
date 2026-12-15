import { notFound } from "next/navigation"
import { campaignPoints } from "@/lib/campaign-locations"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { CandidateDetail } from "./candidate-detail"
import { loadProfileFieldConfig } from "@/lib/profile-field-config"
import { resolveFields } from "@/lib/profile-fields"
import { buildKanzleiOptions } from "@/lib/kanzlei-umkreis"
import { assigneeLabel } from "@/lib/teams"
import { mailCampaignName } from "@/lib/automation-engine"
import { berufsbildLabel } from "@/lib/berufsbild"
import { loadBerufsbilder } from "@/lib/berufsbilder-server"
import { resolveTemplateFieldKeys } from "@/lib/field-templates"
import { revealsSample } from "@/lib/candidate-tags"
import { canSeeSamples as profileSeesSamples } from "@/lib/teams"
import { LIVE_PHASE } from "@/lib/client-assignment"
import { bodyWithoutSavedNote, filesOfMessage } from "@/lib/inbound-replies"
import { getRequestProfile, getRequestUser } from "@/lib/request-auth"
import { ladeDublettenHinweise } from "@/lib/dubletten-hinweis"

export default async function CandidateDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ tab?: string }>
}) {
  const { id } = await params
  const { tab } = await searchParams
  const supabase = await createSupabaseServerClient()

  const [
    { data: candidate },
    { data: history },
    { data: fileRows },
    { data: assignmentRows },
    { data: clientRows },
    { data: profileRows },
    { data: customFieldDefinitionRows },
    { data: kanzleiCampaignRows },
    { data: kanzleiClientRows },
    { data: kanzleiLocationRows },
    { data: kanzleiPositionRows },
    profileFieldConfig,
    { data: taskRows },
    { data: { user } },
    { data: templateRows },
    { data: messageRows },
    { data: messageTemplateRows },
    { data: tagRows },
    berufsbilder,
    dublettenMap,
  ] = await Promise.all([
    supabase
      .from("candidates")
      .select("*, campaigns(title, kind, berufsbild, clients(id, name))")
      .eq("id", id)
      .single(),
    supabase
      .from("candidate_history")
      .select("*")
      .eq("candidate_id", id)
      .order("created_at", { ascending: false }),
    supabase
      .from("candidate_files")
      .select("*")
      .eq("candidate_id", id)
      .order("created_at", { ascending: false }),
    // Alle aktiven Zuordnungen (nicht mehr nur eine) - ein Kandidat kann jetzt
    // gleichzeitig mehreren Kanzleien zugeordnet sein, siehe assignToCampaignAction.
    supabase
      .from("client_assignments")
      .select("id, status, client_id, campaign_id, vorstellung_versuche, campaigns(title, field_template_id)")
      .eq("candidate_id", id)
      .is("removed_at", null),
    supabase
      .from("clients")
      .select("id, name")
      .order("name", { ascending: true }),
    // Für das "Aufgabe erstellen"-Popup direkt auf der Kandidatenseite (Zuweisen-an-Dropdown).
    // Nur Team-Mitglieder sind als Zuständige wählbar (keine Portal-Kunden).
    supabase.from("profiles").select("id, full_name").in("role", ["agency_admin", "agency_member"]).order("full_name", { ascending: true }),
    // Ersetzt FIXED_CUSTOM_FIELDS (candidate-custom-fields.ts) als Quelle für die
    // Zusatzfelder-Anzeige - kein .eq("agency_id", ...) nötig, RLS schränkt bereits auf
    // die eigene Agentur ein (siehe custom_field_definitions-Policies). ALLE
    // Definitionen (aktiv + inaktiv) werden geladen: profile-tab.tsx zeigt nur die
    // aktiven als Boxen, braucht aber auch die inaktiven Keys, damit ein Wert unter
    // einem gerade deaktivierten Feld nicht fälschlich unter "Weitere Felder" auftaucht.
    supabase
      .from("custom_field_definitions")
      .select("id, key, label, sort_order, active, section")
      .order("sort_order", { ascending: true }),
    // Ziele für "Weiterschieben" im Reiter Zuordnung: alle aktiven Kanzlei-Kampagnen.
    supabase
      .from("campaigns")
      .select("id, title, berufsbild, client_id, plz, lat, lng, extra_plz, clients(name, project_phase)")
      .eq("kind", "kanzlei")
      .eq("status", "active")
      .eq("is_demo", false)
      .order("title", { ascending: true }),
    // Kanzleien im Umkreis mit Standorten und gesuchten Stellen (Paket 46).
    supabase.from("clients").select("id, name, ort, lat, lng, status, project_phase").order("name"),
    supabase.from("client_locations").select("client_id, lat, lng"),
    supabase.from("client_positions").select("*").order("sort_order").order("title"),
    loadProfileFieldConfig(supabase),
    // Reiter "Aufgaben" am Kandidaten (Paket 46).
    supabase
      .from("tasks")
      .select("id, title, description, status, due_date, assigned_to, assigned_team, created_by, assignee:profiles!tasks_assigned_to_fkey(full_name), creator:profiles!tasks_created_by_fkey(full_name)")
      .eq("candidate_id", id)
      .order("status")
      .order("due_date", { ascending: true, nullsFirst: false }),
    getRequestUser().then((user) => ({ data: { user } })), // Paket 133: lokal, einmal pro Seitenaufruf
    // Paket 99: Diese Abfragen hängen von nichts ab und liefen vorher erst nach allen
    // anderen, jede in einer eigenen Runde. Jetzt in derselben Runde.
    supabase.from("field_templates").select("id, field_keys, is_default"),
    // Reiter "Kommunikation" (Paket 18, T-84): verschickte Mails, Vorlagen an "Kandidat".
    supabase.from("candidate_messages").select("*").eq("candidate_id", id).order("created_at", { ascending: false }),
    supabase.from("automation_templates").select("id, name, subject, body_html").eq("recipient", "candidate").order("name"),
    supabase.from("candidate_tag_list").select("tag").order("tag"),
    loadBerufsbilder(),
    // Paket 134: Mehrfachbewerbung (gleiche E-Mail oder Telefonnummer) oben anzeigen.
    ladeDublettenHinweise(supabase, [id]),
  ])

  if (!candidate) notFound()

  // Zweite und letzte Runde (Paket 99): alles, was auf Ergebnisse der ersten wartet,
  // gemeinsam statt nacheinander. Signierte Datei-Links in einer Anfrage statt einer pro Datei.
  const creatorIds = [...new Set((history ?? []).map((h) => h.created_by).filter((id): id is string => id !== null))]
  // Eigene Notizen des Kunden im Portal (client_assignment_notes) - braucht die IDs der
  // aktiven Zuordnungen (assignmentRows).
  const assignmentIds = (assignmentRows ?? []).map((a) => a.id)
  const filePaths = (fileRows ?? []).map((f) => f.file_path)
  const [{ data: creatorProfiles }, { data: me }, { data: clientNoteRows }, { data: signedRows }] = await Promise.all([
    creatorIds.length > 0 ? supabase.from("profiles").select("id, full_name").in("id", creatorIds) : Promise.resolve({ data: [] as { id: string; full_name: string | null }[] }),
    // Dass es ein Musterdatensatz ist, sehen nur Admins und der Vertrieb (Paket 76/91).
    getRequestProfile().then((p) => ({ data: p })),
    assignmentIds.length > 0
      ? supabase
          .from("client_assignment_notes")
          .select("id, client_assignment_id, content, created_at")
          .in("client_assignment_id", assignmentIds)
          .order("created_at", { ascending: false })
      : Promise.resolve({ data: [] as { id: string; client_assignment_id: string; content: string; created_at: string }[] }),
    filePaths.length > 0 ? supabase.storage.from("candidate-files").createSignedUrls(filePaths, 3600) : Promise.resolve({ data: [] as { path: string | null; signedUrl: string | null }[] }),
  ])
  const creatorNameById = new Map((creatorProfiles ?? []).map((p) => [p.id, p.full_name]))
  const canSeeSamples = profileSeesSamples(me)
  const historyWithCreatorNames = (history ?? []).filter((h) => canSeeSamples || !revealsSample(h.content)).map((h) => ({
    id: h.id,
    type: h.type,
    content: h.content,
    created_at: h.created_at,
    createdByName: h.created_by ? (creatorNameById.get(h.created_by) ?? null) : null,
  }))

  // Kundenname wird bewusst aus den bereits geladenen assignmentRows/clientRows aufgelöst
  // (statt einer zusätzlichen profiles-Abfrage für den einzelnen Portal-Autor) - braucht
  // keine weitere Datenbankabfrage.
  const clientIdByAssignmentId = new Map((assignmentRows ?? []).map((a) => [a.id, a.client_id]))
  const clientNameById = new Map((clientRows ?? []).map((c) => [c.id, c.name]))
  const clientNotes = (clientNoteRows ?? []).map((n) => {
    const clientId = clientIdByAssignmentId.get(n.client_assignment_id) ?? null
    return {
      id: n.id,
      content: n.content,
      created_at: n.created_at,
      clientName: clientId ? (clientNameById.get(clientId) ?? "Unbekannter Kunde") : "Unbekannter Kunde",
    }
  })

  const signedUrlByPath = new Map((signedRows ?? []).map((s) => [s.path, s.signedUrl]))
  const files = (fileRows ?? []).map((f) => {
    const signedUrl = signedUrlByPath.get(f.file_path) ?? null
    return {
      id: f.id,
      name: f.file_name,
      storage_path: f.file_path,
      size: f.file_size,
      mime_type: f.mime_type,
      created_at: f.created_at,
      signedUrl,
      // Gleicher Link, aber als Download statt im Browser öffnen (Supabase: &download=).
      downloadUrl: signedUrl ? `${signedUrl}&download=${encodeURIComponent(f.file_name)}` : null,
    }
  })

  type CampaignJoin = {
    title: string
    kind: string
    berufsbild: string | null
    clients: { id: string; name: string } | null
  } | null
  const campaigns = candidate.campaigns as CampaignJoin

  const candidateData = {
    id: candidate.id,
    first_name: candidate.first_name,
    last_name: candidate.last_name,
    email: candidate.email,
    phone: candidate.phone,
    status: candidate.status,
    source: candidate.source,
    notes: candidate.notes,
    offene_fragen: candidate.offene_fragen ?? null,
    bewerbung: candidate.bewerbung ?? null,
    cv_werdegang: candidate.cv_werdegang ?? null,
    tags: candidate.tags ?? [],
    description: candidate.description,
    berufsbild: candidate.berufsbild ?? null,
    plz: candidate.plz ?? null,
    lat: candidate.lat ?? null,
    lng: candidate.lng ?? null,
    custom_fields: (candidate.custom_fields as Record<string, string> | null) ?? null,
    is_demo: candidate.is_demo ?? false,
    campaign_id: candidate.campaign_id,
    campaigns: campaigns,
  }

  const activeAssignments = (assignmentRows ?? []).map((a) => {
    const campaignRel = a.campaigns as { title: string } | { title: string }[] | null
    const campaign = Array.isArray(campaignRel) ? campaignRel[0] ?? null : campaignRel
    return {
      id: a.id,
      clientId: a.client_id,
      status: a.status,
      campaignId: a.campaign_id,
      campaignTitle: campaign?.title ?? null,
      versuche: a.vorstellung_versuche ?? 0,
    }
  })

  // Ziele zum Zuordnen/Weiterschieben: nur Kanzleien in der Phase "Live" (Paket 78).
  const kanzleiCampaigns = (kanzleiCampaignRows ?? []).flatMap((c) => {
    const clientRel = c.clients as { name: string; project_phase: string | null } | { name: string; project_phase: string | null }[] | null
    const client = Array.isArray(clientRel) ? clientRel[0] ?? null : clientRel
    if (client?.project_phase !== LIVE_PHASE) return []
    return {
      id: c.id,
      title: c.title,
      berufsbild: c.berufsbild,
      clientId: c.client_id,
      clientName: client?.name ?? "Unbekannter Kunde",
      lat: c.lat ?? null,
      lng: c.lng ?? null,
      // Weitere Standorte zusammengeführter Stellen (Paket 40) als eigene Kartenpunkte.
      extraPoints: campaignPoints(c).filter((p) => p.plz !== c.plz),
    }
  })

  // Feld-Vorlagen der zugeordneten Kanzlei-Kampagnen bestimmen die Zusatzfelder (Paket 8).
  const templateFieldKeys = resolveTemplateFieldKeys(
    templateRows ?? [],
    (assignmentRows ?? [])
      .filter((a) => a.campaign_id)
      .map((a) => (Array.isArray(a.campaigns) ? a.campaigns[0] : a.campaigns)?.field_template_id ?? null)
  )

  const clients = (clientRows ?? []).map((c) => ({ id: c.id, name: c.name }))
  const profiles = (profileRows ?? []).map((p) => ({ id: p.id, full_name: p.full_name }))

  // Reiter "Kommunikation": Platzhalter-Werte für die Vorlagen.
  const knownTags = (tagRows ?? []).map((r) => r.tag).filter((t): t is string => !!t)
  const firstAssignment = (assignmentRows ?? [])[0]
  const assignmentCampaign = firstAssignment
    ? ((Array.isArray(firstAssignment.campaigns) ? firstAssignment.campaigns[0] : firstAssignment.campaigns) as { title: string } | null)
    : null
  const communication = {
    vars: {
      Kandidatenname: `${candidate.first_name} ${candidate.last_name}`.trim(),
      // Stellentitel statt internem Meta-Kampagnennamen (Paket 46).
      Kampagnenname: assignmentCampaign?.title ?? mailCampaignName(campaigns, berufsbildLabel(candidate.berufsbild, berufsbilder)),
      Kundenname: campaigns?.clients?.name ?? clients.find((c) => c.id === firstAssignment?.client_id)?.name ?? "",
      Email: candidate.email ?? "",
      Telefon: candidate.phone ?? "",
      Bewerberlink: "",
    },
    templates: (messageTemplateRows ?? []).map((t) => ({ id: t.id, name: t.name, subject: t.subject, body: t.body_html })),
    messages: (messageRows ?? []).map((m) => {
      // Anhänge einer Antwort direkt an der Nachricht (Paket 78).
      const attachments = filesOfMessage(m, files).map((f) => ({ id: f.id, name: f.name, size: f.size, url: f.signedUrl, downloadUrl: f.downloadUrl }))
      return {
      id: m.id,
      channel: m.channel,
      direction: m.direction,
      fromAddress: m.from_address,
      toAddress: m.to_address,
      subject: m.subject,
      body: attachments.length ? bodyWithoutSavedNote(m.body) : m.body,
      attachments,
      senderName: profiles.find((p) => p.id === m.sent_by)?.full_name ?? null,
      status: m.status,
      error: m.error,
      createdAt: m.created_at,
      }
    }),
  }

  return (
    <CandidateDetail
      candidate={candidateData}
      canSeeSamples={canSeeSamples}
      history={historyWithCreatorNames}
      files={files}
      activeAssignments={activeAssignments}
      clients={clients}
      clientNotes={clientNotes}
      profiles={profiles}
      customFieldDefinitions={customFieldDefinitionRows ?? []}
      templateFieldKeys={templateFieldKeys}
      kanzleiCampaigns={kanzleiCampaigns}
      kanzleien={buildKanzleiOptions(
        (kanzleiClientRows ?? []).filter((c) => c.status !== "Archiviert" && c.project_phase === LIVE_PHASE),
        kanzleiLocationRows ?? [],
        kanzleiPositionRows ?? [],
        resolveFields("stelle", profileFieldConfig.settings)
      )}
      communication={communication}
      tasks={(taskRows ?? []).map((t) => {
        const one = <T,>(v: T | T[] | null) => (Array.isArray(v) ? v[0] ?? null : v)
        return {
          id: t.id,
          title: t.title,
          description: t.description,
          status: t.status,
          due_date: t.due_date,
          assigned_to: t.assigned_to,
          assigned_team: t.assigned_team,
          created_by: t.created_by,
          assigneeName: assigneeLabel(t, (one(t.assignee) as { full_name: string | null } | null)?.full_name ?? null),
          creatorName: (one(t.creator) as { full_name: string | null } | null)?.full_name ?? null,
        }
      })}
      currentUserId={user?.id ?? ""}
      initialTab={tab === "aufgaben" || tab === "zuordnung" || tab === "dateien" || tab === "kommunikation" ? tab : undefined}
      knownTags={knownTags}
      dubletten={dublettenMap.get(id) ?? []}
    />
  )
}
