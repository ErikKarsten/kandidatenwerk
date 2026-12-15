import { notFound } from "next/navigation"
import Link from "@/components/app-link"
import { ArrowLeft, FileText } from "lucide-react"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { NotesSection, type Note } from "./notes-section"
import { PortalFilesList, type PortalFile } from "./files-list"
import { PortalCandidateTabs } from "./candidate-tabs"
import { PortalStatusSelector } from "./status-selector"
import { resolveTemplateFieldKeys } from "@/lib/field-templates"
import { berufsbildLabel } from "@/lib/berufsbild"
import { loadBerufsbilder } from "@/lib/berufsbilder-server"
import { isPortalVisible } from "@/lib/portal-visibility"
import { portalSiehtAlleLeads, standBeiUns } from "@/lib/portal-alle-leads"
import { revealsSample } from "@/lib/candidate-tags"
import { getRequestUser } from "@/lib/request-auth"

export default async function PortalCandidateDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  const supabase = await createSupabaseServerClient()
  const berufsbilderPromise = loadBerufsbilder()

  const [{ data: candidate }, { data: assignment }, alleLeads] = await Promise.all([
    // RLS ("Kunde sieht zugeordnete Kandidaten") liefert hier automatisch nur etwas
    // zurück, wenn der Kandidat diesem Kunden auch wirklich aktiv zugeordnet ist -
    // sonst kommt einfach null zurück, kein Fehler.
    supabase.from("candidates").select("*").eq("id", id).single(),
    supabase
      .from("client_assignments")
      .select("id, status, client_id, campaign_id")
      .eq("candidate_id", id)
      .is("removed_at", null)
      .limit(1)
      .maybeSingle(),
    portalSiehtAlleLeads(supabase),
  ])

  if (!candidate || !assignment || !isPortalVisible(candidate, alleLeads)) notFound()
  const stand = alleLeads && !candidate.is_demo ? standBeiUns(candidate.status) : null

  // Zusatzfelder-Definitionen (Umbau vom 25.09.2026, Schritt 2/3) - bewusst per
  // Service-Role-Client statt über die RLS-Session des Portal-Nutzers gelesen:
  // Portal-Kunden haben agency_id = NULL (Sicherheitsvorfall 22.09.2026), eine
  // RLS-Lockerung dafür kommt nicht infrage. Die Agentur wird stattdessen sicher
  // server-seitig über die bereits RLS-geprüfte Zuordnung (assignment.client_id)
  // hergeleitet, kein Nutzereingabe-Pfad.
  const admin = createSupabaseAdminClient()

  // Paket 133: alles Weitere in EINER Runde. Vorher ~7 Runden nacheinander plus ein
  // Datei-Link pro Datei. Was die Agentur (agency_id) braucht, hängt per .then() am
  // Kunden-Datensatz und läuft trotzdem parallel zum Rest.
  const assignedClientPromise = admin
    .from("clients")
    .select("agency_id, campaign_via_client_brand")
    .eq("id", assignment.client_id)
    .maybeSingle()
    .then((r) => r.data)

  const [
    // Paket 129: Werben wir über die Kundenmarke, sieht die Kanzlei den ganzen Verlauf - es sind
    // ihre eigenen Bewerber. Einträge, die eine andere Kanzlei nennen, bleiben intern.
    verlauf,
    allFieldDefinitions,
    templateRows,
    assignmentCampaign,
    files,
    noteRows,
    user,
  ] = await Promise.all([
    assignedClientPromise.then((ac) => (ac?.campaign_via_client_brand ? ladeVerlauf(admin, candidate.id, assignment.client_id) : null)),
    assignedClientPromise.then(async (ac) => {
      if (!ac?.agency_id) return []
      const { data } = await admin
        .from("custom_field_definitions")
        .select("id, key, label, sort_order, section")
        .eq("agency_id", ac.agency_id)
        .eq("active", true)
        .order("sort_order", { ascending: true })
      return data ?? []
    }),
    // Feld-Vorlage der Kanzlei-Kampagne, über die der Kandidat zugeordnet ist (Paket 8).
    assignedClientPromise.then(async (ac) => {
      if (!ac?.agency_id) return []
      const { data } = await admin.from("field_templates").select("id, field_keys, is_default").eq("agency_id", ac.agency_id)
      return data ?? []
    }),
    assignment.campaign_id
      ? admin.from("campaigns").select("field_template_id").eq("id", assignment.campaign_id).maybeSingle().then((r) => r.data)
      : Promise.resolve(null),
    // Dateien des Kandidaten (Paket 65): alles, was das Team am Kandidaten speichert, sieht
    // die zugeordnete Kanzlei. Gelesen per Service-Role - die Zuordnung ist oben bereits über
    // die RLS-Session des Kunden geprüft (sonst notFound), wie bei den Zusatzfeldern.
    // Signierte Links in EINER Anfrage für alle Dateien.
    (async (): Promise<PortalFile[]> => {
      const { data: fileRows } = await admin
        .from("candidate_files")
        .select("id, file_name, file_path, file_size, mime_type, created_at")
        .eq("candidate_id", id)
        .order("created_at", { ascending: false })
      const rows = fileRows ?? []
      const { data: signed } = rows.length
        ? await admin.storage.from("candidate-files").createSignedUrls(rows.map((f) => f.file_path), 3600)
        : { data: [] as { path: string | null; signedUrl: string }[] }
      const urlByPath = new Map((signed ?? []).map((u) => [u.path, u.signedUrl]))
      return rows.map((f) => ({
        id: f.id,
        name: f.file_name,
        size: f.file_size,
        mime_type: f.mime_type,
        created_at: f.created_at,
        signedUrl: urlByPath.get(f.file_path) ?? null,
      }))
    })(),
    supabase
      .from("client_assignment_notes")
      .select("id, content, created_at, author_id")
      .eq("client_assignment_id", assignment.id)
      .order("created_at", { ascending: true })
      .then((r) => r.data),
    getRequestUser(),
  ])

  const templateKeys = resolveTemplateFieldKeys(
    templateRows,
    assignment.campaign_id ? [assignmentCampaign?.field_template_id ?? null] : []
  )
  const stammdatenFieldDefinitions = allFieldDefinitions.filter((f) => f.section === "stammdaten")
  const zusatzFieldDefinitions = allFieldDefinitions.filter((f) => f.section !== "stammdaten")
  const customFieldDefinitions = templateKeys
    ? templateKeys.map((k) => zusatzFieldDefinitions.find((f) => f.key === k)).filter((f): f is (typeof zusatzFieldDefinitions)[number] => !!f)
    : zusatzFieldDefinitions

  const notes: Note[] = (noteRows ?? []).map((n) => ({
    id: n.id,
    content: n.content,
    created_at: n.created_at,
    isOwn: n.author_id === user?.id,
  }))

  const customFields = (candidate.custom_fields as Record<string, string> | null) ?? {}

  const berufsbilder = await berufsbilderPromise
  return (
    <div className="p-4 sm:p-6 max-w-6xl">
      <Link href="/portal/candidates" className="inline-flex items-center gap-1.5 text-sm text-gray-500 hover:text-gray-700 mb-4">
        <ArrowLeft size={15} />
        Zurück zu meinen Kandidaten
      </Link>

      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-bold text-gray-900">
          {candidate.first_name} {candidate.last_name}
        </h1>
        <div className="flex flex-wrap items-center gap-2">
          {/* Lebenslauf zum Herunterladen (Paket 87) - druckfertige Seite, "Als PDF speichern". */}
          <a
            href={`/lebenslauf/${candidate.id}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-md border bg-white px-3 py-1.5 text-sm font-medium hover:bg-gray-50"
            style={{ borderColor: "#dde3ea", color: "#1e56a0" }}
          >
            <FileText size={14} /> Lebenslauf
          </a>
          {stand && (
            <span className="rounded-full px-2.5 py-1 text-xs" style={{ backgroundColor: stand.bg, color: stand.text }}>
              {stand.label}
            </span>
          )}
          <PortalStatusSelector clientAssignmentId={assignment.id} currentStatus={assignment.status} />
        </div>
      </div>

      {/* Zweispaltig ab lg: rechts die Beschreibung (Paket 15, T-72) - unsere Einschätzung
          und Notizen zum Kandidaten, die der Kunde bisher nicht sah. */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="order-2 min-w-0 lg:order-1">
          <PortalCandidateTabs
            fileCount={files.length}
            noteCount={notes.length}
            profile={
              <div>
              <div className="rounded-xl border bg-white p-6 mb-4" style={{ borderColor: "#dde3ea" }}>
                <span className="text-xs font-semibold uppercase tracking-wide text-gray-400">Stammdaten</span>
                <div className="mt-3 flex flex-col gap-2.5">
                  <FieldRow label="Berufsbild">{berufsbildLabel(candidate.berufsbild, berufsbilder) ?? "—"}</FieldRow>
                  <FieldRow label="E-Mail">{candidate.email || "—"}</FieldRow>
                  <FieldRow label="Telefon">{candidate.phone || "—"}</FieldRow>
                  <FieldRow label="PLZ">{candidate.plz || "—"}</FieldRow>
                  {stammdatenFieldDefinitions.map((f) => (
                    <FieldRow key={f.key} label={f.label}>
                      {customFields[f.key]?.trim() || "—"}
                    </FieldRow>
                  ))}
                </div>
              </div>

              <div className="rounded-xl border bg-white p-6 mb-4" style={{ borderColor: "#dde3ea" }}>
                <span className="text-xs font-semibold uppercase tracking-wide text-gray-400">Zusatzfelder</span>
                {/* Gleiches Boxen-Layout wie die Zusatzfelder im internen Kandidatenprofil
                    (profile-tab.tsx) - hier bewusst als reine, nicht-interaktive Anzeige statt
                    editierbarer Inputs, damit für den Kunden nicht der Eindruck entsteht, er
                    könnte die Werte hier ändern. */}
                <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {customFieldDefinitions.map((f) => {
                    const value = customFields[f.key]?.trim()
                    return (
                      <div key={f.key} className="flex flex-col gap-1">
                        <span className="text-xs font-medium text-gray-400">{f.label}</span>
                        <div
                          className="rounded-md border px-3 py-1.5 text-sm text-gray-900"
                          style={{ borderColor: "#dde3ea", backgroundColor: "#f9fafb" }}
                        >
                          {value || "—"}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
              </div>
            }
            files={
              <div className="rounded-xl border bg-white p-6" style={{ borderColor: "#dde3ea" }}>
                {files.length > 0 ? <PortalFilesList files={files} /> : <p className="text-sm text-gray-400">Noch keine Dateien hinterlegt.</p>}
              </div>
            }
            notes={
              <div className="rounded-xl border bg-white p-6" style={{ borderColor: "#dde3ea" }}>
                <NotesSection clientAssignmentId={assignment.id} notes={notes} />
              </div>
            }
          />
        </div>

        <aside className="order-1 lg:order-2 lg:sticky lg:top-4 lg:self-start">
          <div className="rounded-xl border bg-white p-6" style={{ borderColor: "#dde3ea" }}>
            <span className="text-xs font-semibold uppercase tracking-wide text-gray-400">Beschreibung</span>
            {/* "Beschreibung" im Backend ist das Feld notes (Fix Paket 18). */}
            {candidate.notes?.trim() ? (
              <p className="mt-3 whitespace-pre-wrap text-sm leading-relaxed text-gray-800">{candidate.notes.trim()}</p>
            ) : (
              <p className="mt-3 text-sm text-gray-400">Noch keine Beschreibung hinterlegt.</p>
            )}
            {candidate.offene_fragen?.trim() && (
              <div className="mt-6 border-t pt-4" style={{ borderColor: "#eef2f6" }}>
                <span className="text-xs font-semibold uppercase tracking-wide text-gray-400">Offene Fragen aus Bewerberrunde</span>
                <p className="mt-3 whitespace-pre-wrap text-sm leading-relaxed text-gray-800">{candidate.offene_fragen.trim()}</p>
              </div>
            )}
          </div>
          {verlauf && (
            <div className="mt-4 rounded-xl border bg-white p-6" style={{ borderColor: "#dde3ea" }}>
              <span className="text-xs font-semibold uppercase tracking-wide text-gray-400">Verlauf</span>
              {verlauf.length === 0 ? (
                <p className="mt-3 text-sm text-gray-400">Noch keine Einträge.</p>
              ) : (
                <ol className="mt-3 flex max-h-[32rem] flex-col gap-3 overflow-y-auto pr-1">
                  {verlauf.map((h) => (
                    <li key={h.id} className="border-l-2 pl-3" style={{ borderColor: h.type === "status_change" ? "#1e56a0" : "#dde3ea" }}>
                      <div className="text-xs text-gray-400">
                        {new Date(h.created_at).toLocaleString("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })}
                        {h.von ? ` · ${h.von}` : ""}
                      </div>
                      <p className="whitespace-pre-wrap text-sm leading-relaxed text-gray-800 [overflow-wrap:anywhere]">{h.content}</p>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}
        </aside>
      </div>
    </div>
  )
}

type VerlaufEintrag = { id: string; type: string; content: string; created_at: string; von: string | null }

// Verlauf für Markenkunden (Paket 129) - per Service-Role, die Kanzlei hat keinen RLS-Zugriff auf
// candidate_history. Ausgeblendet: Einträge mit dem Namen einer anderen Kanzlei, bei der der
// Kandidat lief, und Hinweise auf Musterdatensätze.
async function ladeVerlauf(admin: ReturnType<typeof createSupabaseAdminClient>, candidateId: string, clientId: string): Promise<VerlaufEintrag[]> {
  const [{ data: rows }, { data: andere }] = await Promise.all([
    admin.from("candidate_history").select("id, type, content, created_at, created_by").eq("candidate_id", candidateId).order("created_at", { ascending: false }).limit(300),
    admin.from("client_assignments").select("clients(name)").eq("candidate_id", candidateId).neq("client_id", clientId),
  ])
  const fremd = (andere ?? [])
    .map((a) => ((Array.isArray(a.clients) ? a.clients[0] : a.clients) as { name: string } | null)?.name?.trim())
    .filter((n): n is string => !!n && n.length >= 3)
  const sichtbar = (rows ?? []).filter((h) => h.content?.trim() && !revealsSample(h.content) && !fremd.some((n) => (h.content ?? "").includes(n)))
  const ids = [...new Set(sichtbar.map((h) => h.created_by).filter((x): x is string => !!x))]
  const { data: profile } = ids.length ? await admin.from("profiles").select("id, full_name").in("id", ids) : { data: [] }
  const name = new Map((profile ?? []).map((p) => [p.id, p.full_name]))
  return sichtbar.map((h) => ({ id: h.id, type: h.type ?? "note", content: (h.content ?? "").trim(), created_at: h.created_at, von: h.created_by ? name.get(h.created_by) ?? null : null }))
}

function FieldRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-2">
      <div className="shrink-0 text-sm text-gray-500" style={{ minWidth: "9rem" }}>
        {label}
      </div>
      {/* Zeilenumbrüche im Wert behalten, lange Wörter umbrechen (Paket 71). */}
      <div className="min-w-0 whitespace-pre-line text-sm text-gray-900 [overflow-wrap:anywhere]">{children}</div>
    </div>
  )
}
