"use server"

import { isRolle, isTeam, type Rolle, type Team } from "@/lib/teams"
import { createPasswordLink } from "@/lib/password-link"
import { APP_BASE_URL } from "@/lib/app-url"
import { revalidatePath } from "next/cache"
import { createSupabaseServerClient } from "@/lib/supabase-server"
import { createSupabaseAdminClient } from "@/lib/supabase-admin"
import { syncMetaCampaigns } from "@/lib/meta-campaigns-sync"
import { runTrackedCronJob } from "@/lib/cron/job-runs"
import { requireAgencyAdmin as getAgencyAdminContext, requireStaffUser } from "@/lib/auth-guards"
import { removeAvatar, signedAvatarUrl, uploadAvatar, validateAvatar } from "@/lib/team-avatar"

const MIN_PASSWORD_LENGTH = 8

// Aendert den eigenen Namen. Laeuft ueber den Admin-Client, da profiles nur
// SELECT fuer "authenticated" gegrantet hat (siehe 20260901000000_grant_profiles_write.sql
// - INSERT/UPDATE/DELETE nur fuer service_role) - die id kommt aber aus der echten,
// server-seitig verifizierten Session (nicht vom Client uebergeben), es wird also nie
// ein fremdes Profil angefasst.
// Eigenes Profil (Paket 52): Name, Telefon und Foto pflegt jedes Team-Mitglied selbst -
// Rolle, Team und E-Mail (Login) bleiben bei den Admins (Team-Verwaltung).
export async function updateOwnProfileAction(formData: FormData): Promise<{ error: string } | null> {
  const name = String(formData.get("full_name") ?? "").trim()
  const phone = String(formData.get("phone") ?? "").trim()
  const avatar = formData.get("avatar") as File | null
  const dropAvatar = formData.get("remove_avatar") === "1"
  if (!name) return { error: "Name darf nicht leer sein." }
  const newAvatar = avatar && avatar.size > 0 ? avatar : null
  if (newAvatar) {
    const avatarError = validateAvatar(newAvatar)
    if (avatarError) return { error: avatarError }
  }

  const supabase = await createSupabaseServerClient()
  const staffError = await requireStaffUser(supabase)
  if (staffError) return staffError
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: "Nicht eingeloggt." }

  const admin = createSupabaseAdminClient()
  const { data: me } = await admin.from("profiles").select("avatar_path").eq("id", user.id).single()
  let avatarPath = me?.avatar_path ?? null
  try {
    if (newAvatar) avatarPath = await uploadAvatar(admin, user.id, newAvatar, avatarPath)
    else if (dropAvatar && avatarPath) {
      await removeAvatar(admin, avatarPath)
      avatarPath = null
    }
  } catch (err) {
    return { error: `Foto konnte nicht gespeichert werden: ${err instanceof Error ? err.message : err}` }
  }

  const { error } = await admin.from("profiles").update({ full_name: name, phone: phone || null, avatar_path: avatarPath }).eq("id", user.id)
  if (error) return { error: error.message }
  revalidatePath("/dashboard/einstellungen")
  revalidatePath("/dashboard", "layout")
  return null
}

// Eigenes Passwort aendern - im Unterschied zu setNewPasswordAction
// (set-password/actions.ts) braucht es hier KEINE establishInviteSessionAction davor:
// der Nutzer ist bereits regulaer eingeloggt, der normale Server-Client sieht seine
// Session schon per Cookie. supabase.auth.updateUser() wirkt immer auf den gerade
// authentifizierten Nutzer, verlangt bewusst nicht das alte Passwort zur Bestaetigung
// (macht Supabase Auth serverseitig genauso wenig wie die bestehende
// set-password-Seite) - Doppel-Eingabe (Passwort + Wiederholen) ist der einzige Schutz
// vor Vertippern, wie ueberall sonst im Produkt.
export async function updateOwnPasswordAction(password: string): Promise<{ error: string } | null> {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return { error: `Das Passwort muss mindestens ${MIN_PASSWORD_LENGTH} Zeichen lang sein.` }
  }

  const supabase = await createSupabaseServerClient()
  const { error } = await supabase.auth.updateUser({ password })
  if (error) return { error: error.message }

  return null
}

export interface TeamMember {
  id: string
  full_name: string | null
  email: string | null
  role: "agency_admin" | "agency_member"
  // Team zusätzlich zur Rolle (Paket 44).
  team: Team | null
  // Rollen im Team (Paket 129): Vertrieb, Key Account Manager, Recruiter, Backoffice.
  rollen: Rolle[]
  phone: string | null
  avatarUrl: string | null
}

function rollenFrom(formData: FormData): Rolle[] {
  return [...new Set(formData.getAll("rollen").filter(isRolle))]
}

function teamFrom(formData: FormData): Team | null {
  const team = formData.get("team")
  return isTeam(team) ? team : null
}

// Teamliste der eigenen Agentur - fuer die Seite selbst (page.tsx), nicht als Action,
// aber hier mit den Schreib-Actions gebuendelt, da alle drei zusammen die
// Team-Verwaltung ausmachen. profiles.email ist bei bestehenden Team-Profilen NULL
// (nur bei neu ueber inviteTeamMemberAction eingeladenen gesetzt) - fehlende Adressen
// werden wie bei den Portal-Nutzern (clients/[id]/page.tsx) einzeln per Admin-API
// nachgeladen.
export async function getTeamMembers(agencyId: string): Promise<TeamMember[]> {
  const supabase = await createSupabaseServerClient()
  // Zweite Schutzschicht neben RLS: nur Staff (Security-Review 02.10.2026).
  const staffError = await requireStaffUser(supabase)
  if (staffError) return []
  const { data: profiles } = await supabase
    .from("profiles")
    .select("id, full_name, email, role, team, rollen, phone, avatar_path")
    .eq("agency_id", agencyId)
    .in("role", ["agency_admin", "agency_member"])
    .order("created_at", { ascending: true })

  const admin = createSupabaseAdminClient()
  const resolved = await Promise.all(
    (profiles ?? []).map(async ({ avatar_path, ...p }) => {
      const avatarUrl = await signedAvatarUrl(admin, avatar_path)
      if (p.email) return { ...p, avatarUrl } as TeamMember
      const { data } = await admin.auth.admin.getUserById(p.id)
      return { ...p, avatarUrl, email: data.user?.email ?? null } as TeamMember
    })
  )
  return resolved
}

// Pflicht: Name und E-Mail; Telefon und Foto optional (Paket 24) - wer Key Account
// Manager ist, sollte beides pflegen, es erscheint im Kundenportal.
export async function inviteTeamMemberAction(formData: FormData): Promise<{ error: string } | null> {
  const trimmedEmail = String(formData.get("email") ?? "").trim()
  const fullName = String(formData.get("full_name") ?? "").trim()
  const phone = String(formData.get("phone") ?? "").trim()
  const role = formData.get("role") === "agency_admin" ? "agency_admin" : "agency_member"
  const team = teamFrom(formData)
  const inviteRollen = rollenFrom(formData)
  const avatar = formData.get("avatar") as File | null
  if (!fullName) return { error: "Name ist ein Pflichtfeld." }
  if (!trimmedEmail) return { error: "E-Mail-Adresse ist ein Pflichtfeld." }
  // Telefon und Foto optional (Paket 24) - z.B. Vertrieb braucht nur Zugriff.
  const hasAvatar = !!avatar && avatar.size > 0
  if (hasAvatar) {
    const avatarError = validateAvatar(avatar)
    if (avatarError) return { error: avatarError }
  }

  // Nur Agentur-Admins dürfen Team-Zugänge anlegen - vorher reichte ein beliebiger
  // Login, ein Mitarbeiter konnte sich so z.B. weitere Admins einladen
  // (Security-Review 02.10.2026).
  const supabase = await createSupabaseServerClient()
  const guard = await getAgencyAdminContext(supabase)
  if ("error" in guard) return guard
  const ownProfile = { agency_id: guard.staff.agencyId }
  if (!ownProfile.agency_id) return { error: "Eigene Agentur konnte nicht ermittelt werden." }

  const admin = createSupabaseAdminClient()

  // Gleiches Muster wie inviteClientPortalUserAction (clients/[id]/actions.ts): Invite
  // ueber die Auth-Admin-API, danach eigene profiles-Zeile nachziehen. Bei
  // Profil-/Foto-Fehler den bereits eingeladenen Auth-User wieder entfernen, damit
  // kein verwaister Login ohne Profil zurueckbleibt.
  const { data, error } = await admin.auth.admin.inviteUserByEmail(trimmedEmail, {
    redirectTo: `${APP_BASE_URL}/set-password`,
  })
  if (error) return { error: error.message }
  if (!data.user) return { error: "Einladung konnte nicht erstellt werden." }

  let avatarPath: string | null = null
  if (hasAvatar) {
    try {
      avatarPath = await uploadAvatar(admin, data.user.id, avatar!)
    } catch (err) {
      await admin.auth.admin.deleteUser(data.user.id)
      return { error: `Foto konnte nicht gespeichert werden: ${err instanceof Error ? err.message : err}` }
    }
  }

  const { error: profileError } = await admin.from("profiles").insert({
    id: data.user.id,
    role,
    team,
    rollen: inviteRollen,
    agency_id: ownProfile.agency_id,
    email: trimmedEmail,
    full_name: fullName,
    phone: phone || null,
    avatar_path: avatarPath,
  })

  if (profileError) {
    await removeAvatar(admin, avatarPath)
    await admin.auth.admin.deleteUser(data.user.id)
    return { error: profileError.message }
  }

  revalidatePath("/dashboard/einstellungen")
  return null
}

// Team-Mitglied bearbeiten (Name, Rolle, Telefon, Foto) - nur Admins, nur eigene
// Agentur. Die eigene Rolle ist gesperrt, und der letzte Admin kann nicht herabgestuft
// werden. Telefon und Foto sind optional (Paket 24); ein neues Foto ersetzt das alte.
export async function updateTeamMemberAction(profileId: string, formData: FormData): Promise<{ error: string } | null> {
  const name = String(formData.get("full_name") ?? "").trim()
  const phone = String(formData.get("phone") ?? "").trim()
  const role = String(formData.get("role") ?? "")
  const team = teamFrom(formData)
  const rollen = rollenFrom(formData)
  const avatar = formData.get("avatar") as File | null
  if (!name) return { error: "Name ist ein Pflichtfeld." }
  if (role !== "agency_admin" && role !== "agency_member") return { error: "Ungültige Rolle." }
  const newAvatar = avatar && avatar.size > 0 ? avatar : null
  if (newAvatar) {
    const avatarError = validateAvatar(newAvatar)
    if (avatarError) return { error: avatarError }
  }

  const supabase = await createSupabaseServerClient()
  const guard = await getAgencyAdminContext(supabase)
  if ("error" in guard) return guard

  const admin = createSupabaseAdminClient()
  const { data: target } = await admin.from("profiles").select("role, agency_id, avatar_path").eq("id", profileId).maybeSingle()
  if (!target || !["agency_admin", "agency_member"].includes(target.role) || !guard.staff.agencyId || target.agency_id !== guard.staff.agencyId) {
    return { error: "Team-Mitglied nicht gefunden." }
  }
  if (profileId === guard.staff.userId && role !== target.role) return { error: "Deine eigene Rolle kannst du nicht ändern." }
  if (target.role === "agency_admin" && role !== "agency_admin") {
    const { count } = await admin
      .from("profiles")
      .select("id", { count: "exact", head: true })
      .eq("agency_id", guard.staff.agencyId)
      .eq("role", "agency_admin")
    if ((count ?? 0) <= 1) return { error: "Es muss mindestens ein Admin bleiben." }
  }

  let avatarPath = target.avatar_path
  if (newAvatar) {
    try {
      avatarPath = await uploadAvatar(admin, profileId, newAvatar, target.avatar_path)
    } catch (err) {
      return { error: `Foto konnte nicht gespeichert werden: ${err instanceof Error ? err.message : err}` }
    }
  }

  const { error } = await admin.from("profiles").update({ full_name: name, role, team, rollen, phone: phone || null, avatar_path: avatarPath }).eq("id", profileId)
  if (error) return { error: error.message }
  revalidatePath("/dashboard/einstellungen")
  return null
}

// Passwort-Link für ein Team-Mitglied (Paket 54/55): nur Admins, nur eigene Agentur. Der
// Link wird nicht verschickt, sondern angezeigt - der Admin schickt ihn selbst raus. Eigener
// Link ohne Ablaufzeit (/passwort-setzen/…), verbraucht erst beim Speichern; das alte
// Passwort gilt, bis ein neues gesetzt ist.
export async function teamPasswordLinkAction(profileId: string): Promise<{ error: string } | { link: string }> {
  const supabase = await createSupabaseServerClient()
  const guard = await getAgencyAdminContext(supabase)
  if ("error" in guard) return guard
  const admin = createSupabaseAdminClient()
  const { data: target } = await admin.from("profiles").select("role, agency_id").eq("id", profileId).maybeSingle()
  if (!target || !["agency_admin", "agency_member"].includes(target.role) || !guard.staff.agencyId || target.agency_id !== guard.staff.agencyId) {
    return { error: "Team-Mitglied nicht gefunden." }
  }
  try {
    return { link: await createPasswordLink(profileId, guard.staff.userId) }
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) }
  }
}

export async function removeTeamMemberAction(profileId: string): Promise<{ error: string } | null> {
  // Vorher reichte ein beliebiger Login (auch ein Portal-Kunde), um per profileId JEDEN
  // Account zu löschen (Security-Review 02.10.2026). Jetzt: nur Agentur-Admins, und nur
  // Team-Mitglieder der eigenen Agentur.
  const supabase = await createSupabaseServerClient()
  const guard = await getAgencyAdminContext(supabase)
  if ("error" in guard) return guard
  if (profileId === guard.staff.userId) return { error: "Du kannst dich nicht selbst entfernen." }

  const admin = createSupabaseAdminClient()

  const { data: target } = await admin
    .from("profiles")
    .select("role, agency_id, avatar_path")
    .eq("id", profileId)
    .maybeSingle()
  if (
    !target ||
    !["agency_admin", "agency_member"].includes(target.role) ||
    !guard.staff.agencyId ||
    target.agency_id !== guard.staff.agencyId
  ) {
    return { error: "Team-Mitglied nicht gefunden." }
  }
  const { error: profileError } = await admin.from("profiles").delete().eq("id", profileId)
  if (profileError) return { error: profileError.message }
  await removeAvatar(admin, target.avatar_path)

  const { error: authError } = await admin.auth.admin.deleteUser(profileId)
  if (authError) return { error: authError.message }

  revalidatePath("/dashboard/einstellungen")
  return null
}

// agencies hat kein UPDATE-Grant/Policy fuer "authenticated" (nur das GRANT SELECT aus
// 20260715000004_grant_agencies_select.sql) - deshalb auch hier der Admin-Client, mit
// agency_id serverseitig aus dem eigenen Profil ermittelt statt vom Client
// entgegengenommen.
export async function updateAgencyNameAction(name: string): Promise<{ error: string } | null> {
  const trimmed = name.trim()
  if (!trimmed) return { error: "Name darf nicht leer sein." }

  const supabase = await createSupabaseServerClient()
  // Zweite Schutzschicht neben RLS: nur Staff (Security-Review 02.10.2026).
  const staffError = await requireStaffUser(supabase)
  if (staffError) return staffError
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: "Nicht eingeloggt." }

  const { data: ownProfile } = await supabase.from("profiles").select("agency_id").eq("id", user.id).single()
  if (!ownProfile?.agency_id) return { error: "Eigene Agentur konnte nicht ermittelt werden." }

  const admin = createSupabaseAdminClient()
  const { error } = await admin.from("agencies").update({ name: trimmed }).eq("id", ownProfile.agency_id)
  if (error) return { error: error.message }

  revalidatePath("/dashboard/einstellungen")
  return null
}

// Wer bei einem neuen Lead per Mail benachrichtigt wird (Einstellungen ->
// Automatisierung) - agenturweite Liste von Team-Mitgliedern, siehe notifyLeadRecipients
// in lead-notifications.ts.
export async function getLeadNotificationRecipientIds(agencyId: string): Promise<string[]> {
  const supabase = await createSupabaseServerClient()
  // Zweite Schutzschicht neben RLS: nur Staff (Security-Review 02.10.2026).
  const staffError = await requireStaffUser(supabase)
  if (staffError) return []
  const { data } = await supabase
    .from("lead_notification_recipients")
    .select("profile_id")
    .eq("agency_id", agencyId)
  return (data ?? []).map((r) => r.profile_id)
}

// Ersetzt die komplette Empfänger-Liste (loeschen + neu einfuegen) statt einzeln zu
// diffen - bei einer kleinen, seltenen aenderbaren Liste wie dieser reicht das, gleiches
// simples Muster wie an anderen Stellen im Projekt fuer kleine Einstellungs-Listen.
export async function updateLeadNotificationRecipientsAction(
  agencyId: string,
  profileIds: string[]
): Promise<{ error: string } | null> {
  const supabase = await createSupabaseServerClient()
  // Zweite Schutzschicht neben RLS: nur Staff (Security-Review 02.10.2026).
  const staffError = await requireStaffUser(supabase)
  if (staffError) return staffError

  const { error: deleteError } = await supabase
    .from("lead_notification_recipients")
    .delete()
    .eq("agency_id", agencyId)
  if (deleteError) return { error: deleteError.message }

  if (profileIds.length > 0) {
    const { error: insertError } = await supabase
      .from("lead_notification_recipients")
      .insert(profileIds.map((profileId) => ({ agency_id: agencyId, profile_id: profileId })))
    if (insertError) return { error: insertError.message }
  }

  revalidatePath("/dashboard/einstellungen")
  return null
}

// Wer die Sammel-Mail der Matching-Übersicht bekommt (Paket 96, Mo + Do) - gleiches
// Muster wie die Lead-Benachrichtigung oben.
export async function getMatchingMailRecipientIds(agencyId: string): Promise<string[]> {
  const supabase = await createSupabaseServerClient()
  const staffError = await requireStaffUser(supabase)
  if (staffError) return []
  const { data } = await supabase.from("matching_mail_recipients").select("profile_id").eq("agency_id", agencyId)
  return (data ?? []).map((r) => r.profile_id)
}

export async function updateMatchingMailRecipientsAction(agencyId: string, profileIds: string[]): Promise<{ error: string } | null> {
  const supabase = await createSupabaseServerClient()
  const staffError = await requireStaffUser(supabase)
  if (staffError) return staffError

  const { error: deleteError } = await supabase.from("matching_mail_recipients").delete().eq("agency_id", agencyId)
  if (deleteError) return { error: deleteError.message }

  if (profileIds.length > 0) {
    const { error: insertError } = await supabase
      .from("matching_mail_recipients")
      .insert(profileIds.map((profileId) => ({ agency_id: agencyId, profile_id: profileId })))
    if (insertError) return { error: insertError.message }
  }

  revalidatePath("/dashboard/einstellungen")
  return null
}

// ── custom_field_definitions (agenturweit gepflegte Zusatzfelder-Liste) ───────────
// Umbau vom 25.09.2026, ersetzt FIXED_CUSTOM_FIELDS aus candidate-custom-fields.ts als
// Quelle für UI-Anzeige UND Leadtable-/Meta-Extraktion (siehe
// src/lib/custom-field-definitions.ts).

export interface CustomFieldDefinition {
  id: string
  key: string
  label: string
  sort_order: number
  active: boolean
  section: string
}

async function requireAgencyAdmin(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>
): Promise<{ error: string } | null> {
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: "Nicht eingeloggt." }

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single()
  if (profile?.role !== "agency_admin") return { error: "Nur Agentur-Admins können Zusatzfelder verwalten." }

  return null
}

// Kein .eq("agency_id", ...) nötig - die RLS-Policy "Team liest Zusatzfeld-
// Definitionen der eigenen Agentur" schränkt ohnehin schon auf die eigene Agentur ein.
export async function getCustomFieldDefinitions(): Promise<CustomFieldDefinition[]> {
  const supabase = await createSupabaseServerClient()
  // Zweite Schutzschicht neben RLS: nur Staff (Security-Review 02.10.2026).
  const staffError = await requireStaffUser(supabase)
  if (staffError) return []
  const { data } = await supabase
    .from("custom_field_definitions")
    .select("id, key, label, sort_order, active, section")
    .order("sort_order", { ascending: true })
  return data ?? []
}

// Leitet aus der eingegebenen Bezeichnung einen stabilen, technischen Schlüssel ab
// (klein geschrieben, Umlaute transliteriert, Sonderzeichen zu "_") - der Admin gibt
// nur die Bezeichnung ein, ohne sich um einen internen Key kümmern zu müssen, genau
// wie die bestehenden 12 Felder es beim Seed schon hatten.
function slugifyFieldKey(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/ä/g, "ae")
    .replace(/ö/g, "oe")
    .replace(/ü/g, "ue")
    .replace(/ß/g, "ss")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
}

export async function createCustomFieldDefinitionAction(
  agencyId: string,
  label: string,
  section: "stammdaten" | "zusatz" = "zusatz"
): Promise<{ error: string } | null> {
  const trimmedLabel = label.trim()
  if (!trimmedLabel) return { error: "Bezeichnung ist ein Pflichtfeld." }

  const supabase = await createSupabaseServerClient()
  const adminError = await requireAgencyAdmin(supabase)
  if (adminError) return adminError

  const key = slugifyFieldKey(trimmedLabel)
  if (!key) return { error: "Aus dieser Bezeichnung lässt sich kein gültiger interner Schlüssel ableiten." }

  const { data: lastRow } = await supabase
    .from("custom_field_definitions")
    .select("sort_order")
    .eq("agency_id", agencyId)
    .order("sort_order", { ascending: false })
    .limit(1)
    .maybeSingle()
  const nextSortOrder = (lastRow?.sort_order ?? -1) + 1

  const { error } = await supabase.from("custom_field_definitions").insert({
    agency_id: agencyId,
    key,
    label: trimmedLabel,
    sort_order: nextSortOrder,
    section: section === "stammdaten" ? "stammdaten" : "zusatz",
  })
  if (error) {
    if (error.code === "23505") {
      return { error: `Ein Feld mit diesem Namen (interner Schlüssel "${key}") existiert bereits.` }
    }
    return { error: error.message }
  }

  revalidatePath("/dashboard/einstellungen")
  return null
}

export async function updateCustomFieldDefinitionLabelAction(
  id: string,
  label: string
): Promise<{ error: string } | null> {
  const trimmedLabel = label.trim()
  if (!trimmedLabel) return { error: "Bezeichnung ist ein Pflichtfeld." }

  const supabase = await createSupabaseServerClient()
  const adminError = await requireAgencyAdmin(supabase)
  if (adminError) return adminError

  const { error } = await supabase
    .from("custom_field_definitions")
    .update({ label: trimmedLabel, updated_at: new Date().toISOString() })
    .eq("id", id)
  if (error) return { error: error.message }

  revalidatePath("/dashboard/einstellungen")
  return null
}

// "Löschen" ist rein logisch (active=false) - siehe Migration
// 20260925000000_dynamic_custom_field_definitions.sql: bereits gespeicherte
// Kandidaten-Werte unter dem Key bleiben unangetastet und erscheinen bei
// Reaktivierung wieder normal.
export async function setCustomFieldDefinitionActiveAction(
  id: string,
  active: boolean
): Promise<{ error: string } | null> {
  const supabase = await createSupabaseServerClient()
  const adminError = await requireAgencyAdmin(supabase)
  if (adminError) return adminError

  const { error } = await supabase
    .from("custom_field_definitions")
    .update({ active, updated_at: new Date().toISOString() })
    .eq("id", id)
  if (error) return { error: error.message }

  revalidatePath("/dashboard/einstellungen")
  revalidatePath("/dashboard/candidates")
  return null
}

// ── custom_field_review_queue (unbekannte Leadtable-/Meta-Antwortschlüssel) ───────
// Punkt 3 der Anfrage vom 25.09.2026: Extraktion (leadtable-sync-shared.ts,
// meta-leads-sync-shared.ts) legt hier NICHT automatisch neue Felder an, sondern
// vermerkt unbekannte Antwortschlüssel zur manuellen Prüfung durch das Team.

export interface CustomFieldReviewQueueEntry {
  id: string
  raw_key: string
  example_value: string | null
  occurrences: number
  first_seen_at: string
  last_seen_at: string
}

// Kein .eq("agency_id", ...) nötig - RLS schränkt bereits auf die eigene Agentur ein
// (gleiches Muster wie getCustomFieldDefinitions oben).
export async function getPendingCustomFieldReviewQueue(): Promise<CustomFieldReviewQueueEntry[]> {
  const supabase = await createSupabaseServerClient()
  // Zweite Schutzschicht neben RLS: nur Staff (Security-Review 02.10.2026).
  const staffError = await requireStaffUser(supabase)
  if (staffError) return []
  const { data } = await supabase
    .from("custom_field_review_queue")
    .select("id, raw_key, example_value, occurrences, first_seen_at, last_seen_at")
    .eq("status", "pending")
    .order("occurrences", { ascending: false })
  return data ?? []
}

async function setReviewQueueStatus(id: string, status: "dismissed" | "mapped"): Promise<{ error: string } | null> {
  const supabase = await createSupabaseServerClient()
  const adminError = await requireAgencyAdmin(supabase)
  if (adminError) return adminError

  const { data: { user } } = await supabase.auth.getUser()

  const { error } = await supabase
    .from("custom_field_review_queue")
    .update({ status, reviewed_at: new Date().toISOString(), reviewed_by: user?.id ?? null })
    .eq("id", id)
  if (error) return { error: error.message }

  revalidatePath("/dashboard/einstellungen")
  return null
}

export async function dismissCustomFieldReviewQueueEntryAction(id: string): Promise<{ error: string } | null> {
  // Zweite Schutzschicht neben RLS: nur Staff (Security-Review 02.10.2026).
  const guardSupabase = await createSupabaseServerClient()
  const staffError = await requireStaffUser(guardSupabase)
  if (staffError) return staffError

  return setReviewQueueStatus(id, "dismissed")
}

// "Erledigt" heißt hier bewusst nur "geprüft, keine weitere automatische Anzeige mehr" -
// falls das Team daraus ein neues Feld anlegt (über "Hinzufügen" oben), passiert das
// als bewusster, separater Schritt, kein automatisches Verknüpfen.
export async function markCustomFieldReviewQueueEntryDoneAction(id: string): Promise<{ error: string } | null> {
  // Zweite Schutzschicht neben RLS: nur Staff (Security-Review 02.10.2026).
  const guardSupabase = await createSupabaseServerClient()
  const staffError = await requireStaffUser(guardSupabase)
  if (staffError) return staffError

  return setReviewQueueStatus(id, "mapped")
}

// "Jetzt von Meta abgleichen" in Einstellungen -> Meta-Kampagnen (Atlas T-38). Läuft
// sonst stündlich per Cron; wird genauso protokolliert (cron_job_runs), damit ein
// Fehlschlag auch hier die Admin-Mail auslöst. Nur Agentur-Admins.
export async function syncMetaCampaignsNowAction(): Promise<
  { error: string } | { created: number; updated: number; formsLinked: number; areas: number; errors: string[] }
> {
  const supabase = await createSupabaseServerClient()
  const guard = await getAgencyAdminContext(supabase)
  if ("error" in guard) return guard

  const admin = createSupabaseAdminClient()
  try {
    const result = await runTrackedCronJob(admin, "meta-campaigns-sync", async () => {
      const r = await syncMetaCampaigns(admin)
      return { result: r, ok: r.errors.length === 0 }
    })
    revalidatePath("/dashboard/einstellungen")
    revalidatePath("/dashboard/map")
    return { created: result.created, updated: result.updated, formsLinked: result.formsLinked, areas: result.areas, errors: result.errors.slice(0, 5) }
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) }
  }
}
