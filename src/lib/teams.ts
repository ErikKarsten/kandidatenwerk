// Teams zusätzlich zur Rolle (Paket 44): Admin/Mitarbeiter regelt die Rechte, das Team
// ordnet Personen Sales Recruiting oder Vertrieb zu. Aufgaben können einem Team
// zugewiesen werden - im Auswahlfeld als "team:<wert>" neben den Personen-IDs.
export const TEAM_OPTIONS = [
  { value: "sales_recruiting", label: "Sales Recruiting" },
  // Paket 89: Sales Recruiting mit Zugriff auf Active-Sourcing-Kandidaten.
  { value: "sales_recruiting_active_sourcing", label: "Sales Recruiting + Active Sourcing" },
  { value: "vertrieb", label: "Vertrieb" },
] as const

export const ACTIVE_SOURCING_TEAM = "sales_recruiting_active_sourcing"
export const ACTIVE_SOURCING_SOURCE = "active_sourcing"
export const ACTIVE_SOURCING_TAG = "Active Sourcing"

// Active-Sourcing-Kandidaten sehen und anlegen: nur Admins und das Team (Paket 89; in der
// Datenbank zusätzlich per Policy abgesichert).
export function canUseActiveSourcing(profile: { role: string | null; team: string | null } | null): boolean {
  return !!profile && (profile.role === "agency_admin" || profile.team === ACTIVE_SOURCING_TEAM)
}

// Wer zu einem Team gehört: "Sales Recruiting + Active Sourcing" zählt auch als Sales
// Recruiting (Team-Aufgaben, "Mir zugewiesen").
export function teamsCovering(team: string): string[] {
  return team === "sales_recruiting" ? ["sales_recruiting", ACTIVE_SOURCING_TEAM] : [team]
}

export function memberOfTeam(userTeam: string | null | undefined, team: string | null | undefined): boolean {
  return !!userTeam && !!team && teamsCovering(team).includes(userTeam)
}

export type Team = (typeof TEAM_OPTIONS)[number]["value"]

const TEAM_PREFIX = "team:"

export function isTeam(value: unknown): value is Team {
  return TEAM_OPTIONS.some((o) => o.value === value)
}

export function teamLabel(team: string | null | undefined): string | null {
  return TEAM_OPTIONS.find((o) => o.value === team)?.label ?? null
}

// Wert für Auswahlfelder: Person (ID) oder Team ("team:vertrieb").
export function assigneeValue(task: { assigned_to: string | null; assigned_team?: string | null }): string {
  return task.assigned_team ? `${TEAM_PREFIX}${task.assigned_team}` : (task.assigned_to ?? "")
}

export function parseAssignee(value: string): { assigned_to: string | null; assigned_team: Team | null } | null {
  if (value.startsWith(TEAM_PREFIX)) {
    const team = value.slice(TEAM_PREFIX.length)
    return isTeam(team) ? { assigned_to: null, assigned_team: team } : null
  }
  return value ? { assigned_to: value, assigned_team: null } : null
}

// "Mir zugewiesen": direkt oder über das eigene Team.
export function isAssignedTo(task: { assigned_to: string | null; assigned_team?: string | null }, userId: string, userTeam: string | null): boolean {
  return task.assigned_to === userId || memberOfTeam(userTeam, task.assigned_team)
}

// Anzeige "Zugewiesen": Team oder Personenname.
export function assigneeLabel(task: { assigned_team?: string | null }, personName: string | null): string {
  const team = teamLabel(task.assigned_team)
  return team ? `Team ${team}` : (personName ?? "Unbenannt")
}

// Musterdatensätze anlegen dürfen nur Admins und der Vertrieb (Paket 44).
export function canCreateSamples(profile: { role: string | null; team: string | null } | null): boolean {
  return !!profile && (profile.role === "agency_admin" || profile.team === "vertrieb")
}

// Musterdatensätze sehen (Liste, Karte, Kennzeichnung): ebenfalls nur Admins und der
// Vertrieb (Paket 91) - für alle anderen gibt es sie in "Alle Kandidaten" und auf der Karte nicht.
export function canSeeSamples(profile: { role: string | null; team: string | null } | null): boolean {
  return canCreateSamples(profile)
}

// Rollen im Team (Paket 129): was jemand macht - mehrere möglich. Unabhängig von den Rechten
// (Admin/Mitarbeiter) und vom Team. Die Auswahl "Key Account Manager" beim Kunden zeigt nur
// Personen mit dieser Rolle.
export const ROLLEN_OPTIONS = [
  { value: "vertrieb", label: "Vertrieb" },
  { value: "key_account_manager", label: "Key Account Manager" },
  { value: "recruiter", label: "Recruiter" },
  { value: "backoffice", label: "Backoffice" },
] as const

export type Rolle = (typeof ROLLEN_OPTIONS)[number]["value"]
export const KAM_ROLLE: Rolle = "key_account_manager"

export function isRolle(value: unknown): value is Rolle {
  return ROLLEN_OPTIONS.some((o) => o.value === value)
}

export function rolleLabel(rolle: string): string {
  return ROLLEN_OPTIONS.find((o) => o.value === rolle)?.label ?? rolle
}

// Auswahl Key Account Manager: Personen mit der Rolle, dazu der aktuell eingetragene KAM
// (auch ohne Rolle, damit er nicht verschwindet). Hat noch niemand die Rolle, alle zeigen.
export function kamAuswahl<T extends { id: string; rollen?: string[] | null }>(team: T[], aktuell: string | null): T[] {
  const mitRolle = team.filter((t) => (t.rollen ?? []).includes(KAM_ROLLE) || t.id === aktuell)
  return mitRolle.some((t) => (t.rollen ?? []).includes(KAM_ROLLE)) ? mitRolle : team
}
