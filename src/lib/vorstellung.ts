// Kandidat vorstellen (Paket 128): Bevor eine Kanzlei einen zugeordneten Kandidaten bekommt,
// ruft jemand aus dem Team (Einstellungen, vorbelegt Christina Hohler) ihn an und stellt ihm
// die Kanzlei vor. Solange steht die Zuordnung auf "Vorstellung offen" - die Kanzlei sieht
// nichts und bekommt keine Mail. Ergebnis des Anrufs:
//   - Interesse: Zuordnung wird "Neu", die Kanzlei sieht ihn, die Mail-Automatisierung läuft
//   - Kein Interesse: bleibt intern sichtbar als "Wollte nicht vermittelt werden"
//   - Nicht erreicht: Aufgabe einen Werktag später; nach MAX_VERSUCHE muss entschieden werden
// Ausnahme: eigene Bewerbung über eine Kampagne der Kanzlei (client-assignment.ts).
import type { SupabaseClient } from "@supabase/supabase-js"
import type { Database } from "@/types/database"
import { triggerAutomationsNow } from "@/lib/automation-trigger"
import { NICHT_VERMITTELT_STATUS, VORSTELLUNG_STATUS } from "@/lib/assignment-status"
import { addDays, berlinToday } from "@/lib/dashboard-stats"
import { notifyTaskAssigned } from "@/lib/task-notify"
import { MAX_VERSUCHE, VORSTELLUNG_AUFGABE, type VorstellungErgebnis } from "@/lib/vorstellung-text"

type Db = SupabaseClient<Database>

export { MAX_VERSUCHE, VORSTELLUNG_AUFGABE, type VorstellungErgebnis }

// Nächster Werktag (Mo–Fr) nach `datum` (YYYY-MM-DD).
export function naechsterWerktag(datum: string): string {
  let d = addDays(datum, 1)
  for (;;) {
    const tag = new Date(`${d}T12:00:00Z`).getUTCDay()
    if (tag !== 0 && tag !== 6) return d
    d = addDays(d, 1)
  }
}

// Wer die Vorstellungsanrufe macht (Einstellungen). null: die Person, die zuordnet.
export async function vorstellungZustaendig(db: Db): Promise<string | null> {
  const { data } = await (db as unknown as SupabaseClient)
    .from("agency_settings")
    .select("vorstellung_zustaendig_id")
    .not("vorstellung_zustaendig_id", "is", null)
    .limit(1)
    .maybeSingle()
  return (data?.vorstellung_zustaendig_id as string | undefined) ?? null
}

interface ZuordnungInfo {
  id: string
  status: string
  candidateId: string
  clientId: string
  campaignId: string | null
  versuche: number
  kandidat: string
  kanzlei: string
}

function eins<T>(rel: T | T[] | null | undefined): T | null {
  return (Array.isArray(rel) ? rel[0] : rel) ?? null
}

async function ladeZuordnung(db: Db, assignmentId: string): Promise<ZuordnungInfo | null> {
  const { data } = await db
    .from("client_assignments")
    .select("id, status, candidate_id, client_id, campaign_id, vorstellung_versuche, candidates(first_name, last_name), clients(name)")
    .eq("id", assignmentId)
    .is("removed_at", null)
    .maybeSingle()
  if (!data) return null
  const k = eins(data.candidates as { first_name: string | null; last_name: string | null } | null)
  const c = eins(data.clients as { name: string } | null)
  return {
    id: data.id,
    status: data.status,
    candidateId: data.candidate_id,
    clientId: data.client_id,
    campaignId: data.campaign_id,
    versuche: data.vorstellung_versuche ?? 0,
    kandidat: `${k?.first_name ?? ""} ${k?.last_name ?? ""}`.trim() || "Kandidat",
    kanzlei: c?.name ?? "Kanzlei",
  }
}

async function offeneAufgaben(db: Db, z: ZuordnungInfo): Promise<{ id: string; assigned_to: string | null }[]> {
  const { data } = await db
    .from("tasks")
    .select("id, assigned_to")
    .eq("candidate_id", z.candidateId)
    .eq("client_id", z.clientId)
    .eq("title", VORSTELLUNG_AUFGABE)
    .neq("status", "erledigt")
  return data ?? []
}

async function verlauf(db: Db, userId: string, candidateId: string, content: string): Promise<void> {
  const { error } = await db.from("candidate_history").insert({ candidate_id: candidateId, type: "note", content, created_by: userId })
  if (error) console.error("Verlaufseintrag fehlgeschlagen:", error.message)
}

// Nach dem Anlegen einer Zuordnung mit Status "Vorstellung offen": Aufgabe für die
// zuständige Person (fällig heute) und Verlaufseintrag. Idempotent: eine offene Aufgabe
// je Kandidat und Kanzlei.
export async function vorstellungStarten(db: Db, userId: string, assignmentId: string): Promise<void> {
  const z = await ladeZuordnung(db, assignmentId)
  if (!z || z.status !== VORSTELLUNG_STATUS) return
  if ((await offeneAufgaben(db, z)).length > 0) return
  const zustaendig = (await vorstellungZustaendig(db)) ?? userId
  const { data: task, error } = await db
    .from("tasks")
    .insert({
      title: VORSTELLUNG_AUFGABE,
      description: `${z.kandidat} wurde der Kanzlei „${z.kanzlei}“ zugeordnet. Bitte anrufen, die Kanzlei vorstellen und Lust auf die Stelle machen. Ergebnis in Kandidatenwerk eintragen (Matching → Vor Vermittlung oder auf der Kandidatenseite unter Zuordnung) – erst dann sieht die Kanzlei den Kandidaten.`,
      assigned_to: zustaendig,
      created_by: userId,
      candidate_id: z.candidateId,
      client_id: z.clientId,
      due_date: berlinToday(),
    })
    .select("id")
    .single()
  if (error) {
    console.error("Vorstellungs-Aufgabe fehlgeschlagen:", error.message)
    return
  }
  if (zustaendig !== userId) await notifyTaskAssigned(db, task.id, userId)
  await verlauf(db, userId, z.candidateId, `Kanzlei „${z.kanzlei}“ zugeordnet – Vorstellung offen: Die Kanzlei sieht den Kandidaten erst, wenn er nach dem Anruf Interesse hat.`)
}

export async function vorstellungAbschliessen(
  db: Db,
  userId: string,
  assignmentId: string,
  ergebnis: VorstellungErgebnis
): Promise<{ error: string } | { candidateId: string; clientId: string; campaignId: string | null; versuche: number }> {
  const z = await ladeZuordnung(db, assignmentId)
  if (!z) return { error: "Zuordnung nicht gefunden." }
  const erlaubt = ergebnis === "interesse" ? [VORSTELLUNG_STATUS, NICHT_VERMITTELT_STATUS] : [VORSTELLUNG_STATUS]
  if (!erlaubt.includes(z.status)) return { error: "Für diese Zuordnung ist keine Vorstellung offen." }
  const aufgaben = await offeneAufgaben(db, z)
  const jetzt = new Date().toISOString()
  const ergebnisInfo = { candidateId: z.candidateId, clientId: z.clientId, campaignId: z.campaignId }

  if (ergebnis === "nicht_erreicht") {
    const versuche = z.versuche + 1
    const { error } = await db.from("client_assignments").update({ vorstellung_versuche: versuche }).eq("id", z.id).eq("status", VORSTELLUNG_STATUS)
    if (error) return { error: error.message }
    const faellig = naechsterWerktag(berlinToday())
    if (aufgaben.length > 0) await db.from("tasks").update({ due_date: faellig }).in("id", aufgaben.map((a) => a.id))
    await verlauf(
      db,
      userId,
      z.candidateId,
      versuche >= MAX_VERSUCHE
        ? `Vorstellung „${z.kanzlei}“: ${versuche}× nicht erreicht – bitte entscheiden: trotzdem an die Kanzlei geben oder „Wollte nicht vermittelt werden“.`
        : `Vorstellung „${z.kanzlei}“: nicht erreicht (Versuch ${versuche} von ${MAX_VERSUCHE}), nächster Versuch am ${new Date(`${faellig}T12:00:00Z`).toLocaleDateString("de-DE", { timeZone: "UTC" })}.`
    )
    return { ...ergebnisInfo, versuche }
  }

  if (ergebnis === "interesse") {
    // created_at = jetzt: Mail-Automatisierung und ihre Verzögerung zählen ab der Weitergabe
    // (wie bei eigenen Kampagnen-Leads, own-campaign-leads.ts).
    const { error } = await db.from("client_assignments").update({ status: "inbox", created_at: jetzt }).eq("id", z.id).eq("status", z.status)
    if (error) return { error: error.message }
    await verlauf(db, userId, z.candidateId, `Vorstellung „${z.kanzlei}“: Kandidat hat Interesse – an die Kanzlei weitergegeben.`)
    if (z.campaignId) triggerAutomationsNow([z.campaignId])
  } else {
    const { error } = await db.from("client_assignments").update({ status: NICHT_VERMITTELT_STATUS }).eq("id", z.id).eq("status", VORSTELLUNG_STATUS)
    if (error) return { error: error.message }
    await verlauf(db, userId, z.candidateId, `Vorstellung „${z.kanzlei}“: Kandidat wollte nicht vermittelt werden. Die Kanzlei hat ihn nicht gesehen.`)
  }
  if (aufgaben.length > 0) {
    await db.from("tasks").update({ status: "erledigt", completed_at: jetzt }).in("id", aufgaben.map((a) => a.id))
  }
  return { ...ergebnisInfo, versuche: z.versuche }
}
