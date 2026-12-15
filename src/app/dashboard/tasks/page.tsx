import { createSupabaseServerClient } from "@/lib/supabase-server"
import { TasksList } from "./tasks-list"
import { assigneeLabel } from "@/lib/teams"
import { getRequestProfile, getRequestUser } from "@/lib/request-auth"

interface ProfileJoin {
  full_name: string | null
}
interface CandidateJoin {
  first_name: string
  last_name: string
}

export default async function TasksPage() {
  const supabase = await createSupabaseServerClient()

  const user = await getRequestUser() // Paket 133: lokal geprüft, einmal pro Seitenaufruf

  const [{ data: taskRows }, { data: profileRows }, { data: me }] = await Promise.all([
    supabase
      .from("tasks")
      .select(
        `id, title, description, status, due_date, created_at, completed_at,
         assigned_to, assigned_team, created_by, candidate_id, client_id,
         assignee:profiles!tasks_assigned_to_fkey(full_name),
         creator:profiles!tasks_created_by_fkey(full_name),
         candidates(first_name, last_name),
         clients(name)`
      )
      .order("created_at", { ascending: false }),
    // Nur Team-Mitglieder sind als Zuständige wählbar (keine Portal-Kunden).
    supabase.from("profiles").select("id, full_name").in("role", ["agency_admin", "agency_member"]).order("full_name", { ascending: true }),
    // Eigenes Team (Paket 44): Team-Aufgaben zählen als "Mir zugewiesen".
    getRequestProfile().then((p) => ({ data: p })),
  ])

  const tasks = (taskRows ?? []).map((t) => {
    const assignee = (Array.isArray(t.assignee) ? t.assignee[0] : t.assignee) as ProfileJoin | null
    const creator = (Array.isArray(t.creator) ? t.creator[0] : t.creator) as ProfileJoin | null
    const candidate = (Array.isArray(t.candidates) ? t.candidates[0] : t.candidates) as CandidateJoin | null
    return {
      id: t.id,
      title: t.title,
      description: t.description,
      status: t.status,
      due_date: t.due_date,
      created_at: t.created_at,
      completed_at: t.completed_at,
      assigned_to: t.assigned_to,
      assigned_team: t.assigned_team,
      created_by: t.created_by,
      candidate_id: t.candidate_id,
      assigneeName: assigneeLabel(t, assignee?.full_name ?? null),
      creatorName: creator?.full_name ?? null,
      candidateName: candidate ? `${candidate.first_name} ${candidate.last_name}` : null,
      client_id: t.client_id,
      clientName: ((Array.isArray(t.clients) ? t.clients[0] : t.clients) as { name: string } | null)?.name ?? null,
    }
  })

  const profiles = (profileRows ?? []).map((p) => ({ id: p.id, full_name: p.full_name }))

  return (
    <div className="flex flex-col gap-8 p-4 sm:p-8" style={{ backgroundColor: "#f0f4f8", minHeight: "100%" }}>
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Aufgaben</h1>
        <p className="mt-1 text-sm text-gray-500">{tasks.length} Einträge</p>
      </div>

      <TasksList
        tasks={tasks}
        profiles={profiles}
        currentUserId={user?.id ?? ""}
        currentUserTeam={me?.team ?? null}
      />
    </div>
  )
}
