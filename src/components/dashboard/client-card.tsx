import { Badge } from "@/components/ui/badge"
import { ASSIGNMENT_STATUS_OPTIONS, type AssignmentStatusValue } from "@/lib/assignment-status"
import { LIVE_PHASE } from "@/lib/client-project"
import { CANDIDATE_STATUS_OPTIONS, CANDIDATE_STATUS_FALLBACK_COLORS } from "@/lib/candidate-status"

// Pipeline nach dem Status beim Kunden (Paket 31) - zugeordnete Kandidaten sind intern
// immer "vorqualifiziert", entscheidend ist, was der Kunde gesetzt hat.
const STATUS_COLORS = Object.fromEntries(
  ASSIGNMENT_STATUS_OPTIONS.map((o) => [o.value, { bar: o.text, label: o.label }])
) as Record<AssignmentStatusValue, { bar: string; label: string }>

export interface PipelineSegment {
  status: AssignmentStatusValue
  count: number
}

export interface ClientCardProps {
  id: string
  name: string
  active: boolean
  tags: string[]
  stats: {
    kandidaten: number
    kampagnen: number
    eingestellt: number
  }
  pipeline: PipelineSegment[]
  // Status der Leads aus den eigenen Kampagnen, die der Kanzlei noch nicht zugeordnet sind
  // (Paket 116) - Kandidaten-Status statt Status beim Kunden.
  leadPipeline?: { status: string; count: number }[]
  // Projekt-Infos (Paket 13): Phase, Key Account Manager, Kanzleiprofil final?
  project?: { phase: string; phaseLabel: string; phaseColor: string; kamName: string | null; profileFinalized: boolean }
  // Werbung über die Kundenmarke (Paket 128): grau schraffiert hervorgehoben.
  kundenmarke?: boolean
}

// Graue Schraffur für Markenkunden - deutlich anders als die weißen Karten, Text bleibt lesbar.
const MARKE_STYLE = {
  borderColor: "#9ca3af",
  backgroundImage: "repeating-linear-gradient(-45deg, #f3f4f6 0 10px, #e5e7eb 10px 20px)",
}

export function ClientCard({ name, active, tags, stats, pipeline, leadPipeline = [], project, kundenmarke = false }: ClientCardProps) {
  const total = pipeline.reduce((s, p) => s + p.count, 0)
  const leadSegmente = leadPipeline.map((seg) => {
    const opt = CANDIDATE_STATUS_OPTIONS.find((o) => o.value === seg.status)
    return { key: seg.status, label: opt?.label ?? seg.status, color: opt?.dot ?? CANDIDATE_STATUS_FALLBACK_COLORS.dot, count: seg.count }
  })
  const kundeSegmente = pipeline.map((seg) => ({ key: seg.status, label: STATUS_COLORS[seg.status].label, color: STATUS_COLORS[seg.status].bar, count: seg.count }))
  // Oben rechts nur "Live", wenn die Projektphase live ist (Paket 78) - "Aktiv" war
  // irreführend, solange eine Kanzlei noch im Onboarding steckt. Andere Phasen stehen
  // in der Zeile darunter. Ohne Projekt-Infos wie bisher Aktiv/Inaktiv.
  const live = project ? project.phase === LIVE_PHASE : active
  const badge = project ? (live ? "Live" : null) : active ? "Aktiv" : "Inaktiv"

  return (
    <div
      className="rounded-xl border bg-white flex flex-col overflow-hidden"
      style={kundenmarke ? MARKE_STYLE : { borderColor: "#dde3ea" }}
    >
      <div className="flex flex-col gap-3 p-5 flex-1">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: live ? "#1a9a6a" : "#9ca3af" }}
            />
            <h3 className="truncate font-semibold text-gray-900">{name}</h3>
          </div>
          {badge && (
            <span
              className="shrink-0 rounded-full px-2 py-0.5 text-xs font-medium"
              style={{
                backgroundColor: live ? "#1a9a6a18" : "#9ca3af18",
                color: live ? "#1a9a6a" : "#6b7280",
              }}
            >
              {badge}
            </span>
          )}
        </div>

        {kundenmarke && (
          <span
            className="self-start rounded-md border px-2 py-0.5 text-xs font-medium"
            style={{ borderColor: "#9ca3af", backgroundColor: "#ffffff", color: "#374151" }}
          >
            Werbung über Kundenmarke
          </span>
        )}

        {project && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {!live && (
              <span className="rounded-full px-2 py-0.5 font-medium" style={{ backgroundColor: `${project.phaseColor}18`, color: project.phaseColor }}>
                {project.phaseLabel}
              </span>
            )}
            <span className="text-gray-500">{project.kamName ? `KAM: ${project.kamName}` : "Kein KAM"}</span>
            {!project.profileFinalized && (
              <span className="inline-flex items-center gap-1 text-amber-700">
                <span className="h-1.5 w-1.5 rounded-full bg-amber-500" /> Profil offen
              </span>
            )}
          </div>
        )}

        {tags.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {tags.map((tag) => (
              <Badge key={tag} variant="outline" className="text-xs">
                {tag}
              </Badge>
            ))}
          </div>
        )}

        <div className="grid grid-cols-3 gap-2 pt-1">
          <Stat label="Kandidaten" value={stats.kandidaten} />
          <Stat label="Kampagnen" value={stats.kampagnen} />
          <Stat label="Eingestellt" value={stats.eingestellt} />
        </div>
      </div>

      {leadSegmente.length > 0 && <Pipeline titel="Leads" segmente={leadSegmente} />}
      {total > 0 && <Pipeline titel="Bei der Kanzlei" segmente={kundeSegmente} />}
    </div>
  )
}

// Farbbalken + Legende (Paket 31; seit Paket 116 zweimal: Leads und Status beim Kunden).
function Pipeline({ titel, segmente }: { titel: string; segmente: { key: string; label: string; color: string; count: number }[] }) {
  const summe = segmente.reduce((s, p) => s + p.count, 0)
  return (
    <div>
      <div className="flex h-1.5 w-full overflow-hidden">
        {segmente.map((seg) => (
          <div key={seg.key} title={`${seg.label}: ${seg.count}`} style={{ width: `${(seg.count / summe) * 100}%`, backgroundColor: seg.color }} />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 bg-white px-5 py-2.5">
        <span className="text-xs font-medium text-gray-700">{titel}:</span>
        {segmente.map((seg) => (
          <span key={seg.key} className="flex items-center gap-1 text-xs text-gray-500">
            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: seg.color }} />
            {seg.label} ({seg.count})
          </span>
        ))}
      </div>
    </div>
  )
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex flex-col items-center rounded-lg py-2" style={{ backgroundColor: "#f0f4f8" }}>
      <span className="text-lg font-semibold text-gray-900">{value}</span>
      <span className="text-xs text-gray-500">{label}</span>
    </div>
  )
}
