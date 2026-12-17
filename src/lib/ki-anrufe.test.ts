import { describe, expect, it } from "vitest"
import { ABSTAND_MS, berlinTagesbeginn, ergebnisKorrigieren, naechsterVersuchAb, botOnline, eintragFuer, faelligkeit, inAnrufzeit, kuerzlichAngerufeneNummern, pruefeEingabe, SPERRE_MS, statusNachAnruf, telefonE164, type AnrufZeile } from "./ki-anrufe"
import { buildTagesberichtHtml, sendKiTagesbericht, type TagesberichtZeile } from "./cron/ki-tagesbericht"
import { buildPruefungHtml } from "./cron/ki-pruefung"

const NOW = Date.parse("2026-12-02T10:00:00Z")
const zeile = (stundenHer: number, ergebnis: string | null, extra: Partial<AnrufZeile> = {}): AnrufZeile => ({
  candidate_id: "k1",
  geholt_am: new Date(NOW - stundenHer * 3600_000).toISOString(),
  beendet_am: ergebnis ? new Date(NOW - stundenHer * 3600_000 + 60_000).toISOString() : null,
  ergebnis,
  rueckruf_um: null,
  ...extra,
})

describe("KI-Anrufe: Warteschlange (Paket 118)", () => {
  it("ruft neue Kandidaten zuerst an, die neuesten vorn", () => {
    expect(faelligkeit([], NOW, NOW - 1000)).toEqual({ prio: 1, versuch: 1, sortierung: -(NOW - 1000) })
  })

  it("wartet einen Tag zwischen Versuchen und hört nach drei Versuchen ohne Erfolg auf", () => {
    expect(faelligkeit([zeile(2, "voicemail")], NOW, 0)).toBeNull()
    expect(faelligkeit([zeile(ABSTAND_MS / 3600_000 + 1, "voicemail")], NOW, 0)).toMatchObject({ prio: 2, versuch: 2 })
    expect(faelligkeit([zeile(100, "voicemail"), zeile(60, "nicht_erreicht"), zeile(30, "fehler")], NOW, 0)).toBeNull()
  })

  it("versucht es nach einem Vormittagsanruf am selben Tag ab 16 Uhr noch einmal (Paket 133)", () => {
    // 14.12.2026, Winterzeit: 09:30 Uhr deutsche Zeit = 08:30Z, 16 Uhr = 15:00Z
    const morgens = Date.parse("2026-12-14T08:30:00Z")
    expect(naechsterVersuchAb(morgens)).toBe(Date.parse("2026-12-14T15:00:00Z"))
    const z = (ergebnis: string): AnrufZeile => ({ candidate_id: "k1", geholt_am: new Date(morgens).toISOString(), beendet_am: new Date(morgens + 60_000).toISOString(), ergebnis, rueckruf_um: null })
    expect(faelligkeit([z("voicemail")], Date.parse("2026-12-14T14:59:00Z"), 0)).toBeNull()
    expect(faelligkeit([z("voicemail")], Date.parse("2026-12-14T15:00:00Z"), 0)).toMatchObject({ prio: 2, versuch: 2 })
    // Sommerzeit: 11:59 Uhr = 09:59Z, 16 Uhr = 14:00Z
    expect(naechsterVersuchAb(Date.parse("2026-07-01T09:59:00Z"))).toBe(Date.parse("2026-07-01T14:00:00Z"))
    // Ab 12 Uhr angerufen: wie bisher ein Tag Abstand
    const mittags = Date.parse("2026-12-14T11:00:00Z")
    expect(naechsterVersuchAb(mittags)).toBe(mittags + ABSTAND_MS)
  })

  it("Kollegin gewünscht: keine KI-Anrufe mehr, auch als Rückruf gemeldet oder beim Nachfassen (Paket 135)", () => {
    expect(ergebnisKorrigieren("rueckruf", "Natascha möchte lieber mit einer menschlichen Kollegin sprechen. Montag passt.")).toBe("mitarbeiter_gewuenscht")
    expect(ergebnisKorrigieren("rueckruf", null, null, "Möchte mit einer Kollegin sprechen")).toBe("mitarbeiter_gewuenscht")
    expect(ergebnisKorrigieren("rueckruf", "Er ist krank, Rückruf in zwei Wochen; hat evtl. schon mit einem Kollegen gesprochen.")).toBe("rueckruf")
    expect(ergebnisKorrigieren("profil_aufgenommen", "möchte später mit einer menschlichen Kollegin sprechen")).toBe("profil_aufgenommen")
    // Beim Bewerbungsanruf Kollegin gewünscht, Team setzt Status zurück, Aufgabe „Jobwechsel relevant?“ offen: kein Nachfassen.
    expect(eintragFuer([zeile(100, "mitarbeiter_gewuenscht", { art: "bewerbung" })], NOW, 0, "vorqualifiziert", "aufgabe-1")).toBeNull()
    expect(faelligkeit([zeile(100, "mitarbeiter_gewuenscht")], NOW, 0)).toBeNull()
  })

  it("zählt freigegebene Anrufe nicht und sperrt laufende", () => {
    expect(faelligkeit([zeile(1, "freigegeben")], NOW, 0)).toMatchObject({ prio: 1, versuch: 1 })
    expect(faelligkeit([zeile(SPERRE_MS / 3600_000 / 2, null)], NOW, 0)).toBeNull()
  })

  it("ruft nach einem Gespräch oder dem Wunsch nach einer Kollegin nie wieder an", () => {
    for (const e of ["profil_aufgenommen", "mitarbeiter_gewuenscht", "do_not_call", "kein_interesse"]) {
      expect(faelligkeit([zeile(500, e)], NOW, 0)).toBeNull()
    }
  })

  it("holt vereinbarte Rückrufe zur vereinbarten Zeit vor allen anderen", () => {
    const um = new Date(NOW - 60_000).toISOString()
    expect(faelligkeit([zeile(3, "rueckruf", { rueckruf_um: um })], NOW, 0)).toEqual({ prio: 0, versuch: 2, sortierung: Date.parse(um) })
    expect(faelligkeit([zeile(3, "rueckruf", { rueckruf_um: new Date(NOW + 3600_000).toISOString() })], NOW, 0)).toBeNull()
  })

  it("ruft werktags 9–19 Uhr und am Wochenende 10–15 Uhr an", () => {
    expect(inAnrufzeit(new Date("2026-12-02T09:30:00Z"))).toBe(true) // Mi 10:30
    expect(inAnrufzeit(new Date("2026-12-02T07:30:00Z"))).toBe(false) // Mi 8:30
    expect(inAnrufzeit(new Date("2026-12-02T18:30:00Z"))).toBe(false) // Mi 19:30
    expect(inAnrufzeit(new Date("2026-12-05T08:30:00Z"))).toBe(false) // Sa 9:30
    expect(inAnrufzeit(new Date("2026-12-05T09:00:00Z"))).toBe(true) // Sa 10:00
    expect(inAnrufzeit(new Date("2026-12-06T13:59:00Z"))).toBe(true) // So 14:59
    expect(inAnrufzeit(new Date("2026-12-06T14:00:00Z"))).toBe(false) // So 15:00
  })

  it("ruft alte Kandidaten mit offener Jobwechsel-Aufgabe nach den neuen an (Nachfassen)", () => {
    // Neu: noch nie nachgefasst → Prio 3, auch wenn es frühere normale KI-Anrufe gab.
    expect(eintragFuer([zeile(500, "nicht_erreicht")], NOW, 0, "vorqualifiziert", "t1")).toMatchObject({ art: "reaktivierung", aufgabeId: "t1", f: { prio: 3, versuch: 1 } })
    // Ohne Aufgabe: normaler Ablauf.
    expect(eintragFuer([], NOW, 0, "neu", null)).toMatchObject({ art: "bewerbung", f: { prio: 1 } })
    // Team ist dran oder abgeschlossen: nicht anrufen.
    expect(eintragFuer([], NOW, 0, "in_kontakt", "t1")).toBeNull()
    expect(eintragFuer([], NOW, 0, "nicht_auf_suche", "t1")).toBeNull()
    // Nachfass-Anruf vor kurzem: Abstand gilt; vereinbarter Rückruf bleibt Prio 0.
    expect(eintragFuer([zeile(2, "voicemail", { art: "reaktivierung" })], NOW, 0, "vorqualifiziert", "t1")).toBeNull()
    const um = new Date(NOW - 60_000).toISOString()
    expect(eintragFuer([zeile(3, "rueckruf", { art: "reaktivierung", rueckruf_um: um })], NOW, 0, "vorqualifiziert", "t1")).toMatchObject({ f: { prio: 0 } })
    // Läuft gerade irgendein Anruf: gesperrt.
    expect(eintragFuer([zeile(SPERRE_MS / 3600_000 / 2, null)], NOW, 0, "vorqualifiziert", "t1")).toBeNull()
  })

  it("setzt bei alten Kandidaten ohne Wechselwunsch „Derzeit nicht auf Suche“", () => {
    expect(statusNachAnruf("nicht_auf_suche", "vorqualifiziert", "reaktivierung")).toBe("nicht_auf_suche")
    expect(statusNachAnruf("profil_aufgenommen", "vorqualifiziert", "reaktivierung")).toBe("in_pruefung")
    expect(statusNachAnruf("nicht_auf_suche", "neu")).toBe("in_pruefung")
  })

  it("merkt sich kürzlich angerufene Nummern, auch in anderer Schreibweise", () => {
    const nummern = kuerzlichAngerufeneNummern([
      { ergebnis: "nicht_erreicht", candidates: { phone: "0171 2345678" } },
      { ergebnis: null, candidates: [{ phone: "+49 160 1112223" }] },
      { ergebnis: "freigegeben", candidates: { phone: "0170 9998887" } },
      { ergebnis: "voicemail", candidates: null },
    ])
    expect([...nummern].sort()).toEqual(["+491601112223", "+491712345678"])
  })

  it("bringt deutsche Telefonnummern ins Format +49", () => {
    expect(telefonE164("0152 / 123 456 78")).toBe("+4915212345678")
    expect(telefonE164("0049 30 1234567")).toBe("+49301234567")
    expect(telefonE164("4915212345678")).toBe("+4915212345678")
    expect(telefonE164("+43 660 1234567")).toBeNull()
    expect(telefonE164("123")).toBeNull()
  })

  it("prüft das gemeldete Ergebnis", () => {
    expect(pruefeEingabe({ ergebnis: "vorqualifiziert" })).toHaveProperty("error")
    expect(pruefeEingabe({ ergebnis: "rueckruf", rueckrufUm: "morgen" })).toHaveProperty("error")
    expect(pruefeEingabe({ ergebnis: "profil_aufgenommen", dauerSekunden: 240 })).toMatchObject({ ergebnis: "profil_aufgenommen" })
  })

  it("listet in der Mail alle Kandidaten in Prüfung mit Link", () => {
    const html = buildPruefungHtml([
      { id: "a1", name: "Inna <Test>", berufsbild: "steuerfachangestellte", seit: "2026-12-01T08:00:00Z", kiAnruf: true },
      { id: "b2", name: "Max Muster", berufsbild: null, seit: null, kiAnruf: false },
    ])
    expect(html).toContain("2 Kandidaten warten auf Prüfung")
    expect(html).toContain("/dashboard/candidates/a1")
    expect(html).toContain("Inna &lt;Test&gt;")
    expect(html).toContain("Steuerfachangestellte · KI-Anruf · seit 01.12.2026")
    expect(html).toContain("matching?tab=pruefung")
  })
})

describe("KI-Anrufe: Status nach dem Anruf (Paket 120)", () => {
  it("Gespräch -> in Prüfung, kein Interesse -> abgelehnt, Mensch gewünscht -> in Kontakt", () => {
    expect(statusNachAnruf("profil_aufgenommen", "nicht_erreicht")).toBe("in_pruefung")
    expect(statusNachAnruf("sonstiges", "neu")).toBe("in_pruefung")
    expect(statusNachAnruf("kein_interesse", "neu")).toBe("abgelehnt")
    expect(statusNachAnruf("do_not_call", "nicht_erreicht_mail")).toBe("abgelehnt")
    expect(statusNachAnruf("mitarbeiter_gewuenscht", "neu")).toBe("in_kontakt")
  })
  it("nicht erreicht nur aus 'neu', nie '+ Mail'", () => {
    expect(statusNachAnruf("nicht_erreicht", "neu")).toBe("nicht_erreicht")
    expect(statusNachAnruf("voicemail", "neu")).toBe("nicht_erreicht")
    expect(statusNachAnruf("voicemail", "nicht_erreicht")).toBeNull()
    expect(statusNachAnruf("nicht_erreicht", "nicht_erreicht_mail")).toBeNull()
    expect(statusNachAnruf("fehler", "neu")).toBeNull()
    expect(statusNachAnruf("rueckruf", "neu")).toBeNull()
  })
})

describe("KI-Anrufe: Tagesbericht (Paket 120)", () => {
  const zeile = (z: Partial<TagesberichtZeile>): TagesberichtZeile => ({
    id: "a", candidate_id: "c", versuch: 1, geholt_am: "2026-12-02T10:00:00Z", beendet_am: "2026-12-02T10:05:00Z", ergebnis: "nicht_erreicht",
    dauer_sekunden: null, zusammenfassung: null, stimme: null, aufnahme_pfad: null, rueckruf_um: null, name: "Testa Muster", ohneErfolgGesamt: 1, ...z,
  })
  it("gruppiert Gespräche und markiert den dritten erfolglosen Versuch", () => {
    const html = buildTagesberichtHtml(
      [
        zeile({ id: "1", candidate_id: "k1", ergebnis: "profil_aufgenommen", dauer_sekunden: 240, name: "Anna <A>", zusammenfassung: "Sucht Teilzeit" }),
        zeile({ id: "2", candidate_id: "k2", ergebnis: "kein_interesse", dauer_sekunden: 30, name: "Bernd B" }),
        zeile({ id: "3", candidate_id: "k3", ergebnis: "voicemail", name: "Clara C", ohneErfolgGesamt: 3 }),
        zeile({ id: "4", candidate_id: "k4", ergebnis: "nicht_erreicht", name: "Dora D", ohneErfolgGesamt: 1 }),
      ],
      "2026-12-02",
      42
    )
    expect(html).toContain("4 Anrufe, davon 2 Gespräche (50 %)")
    expect(html).toContain("Noch in der Warteschlange: 42")
    expect(html).toContain("Profil aufgenommen → „In Prüfung“ (1)")
    expect(html).toContain("Anna &lt;A&gt;")
    expect(html).toContain("Kein Interesse → „Abgelehnt“ (1)")
    expect(html).toContain("Nicht erreicht (2)")
    expect(html).toContain("Versuch 3/3")
    expect(html).toContain("Der Bot ruft nicht mehr an")
    expect(html).toContain("Versuch 1/3")
    expect(html).toContain("von=2026-12-02&bis=2026-12-02")
    expect(html).not.toContain("Rückruf vereinbart")
  })
  it("schickt nur werktags um 19 Uhr deutscher Zeit", async () => {
    const db = {} as never
    expect((await sendKiTagesbericht(db, new Date("2026-12-02T12:00:00Z"))).skipped).toMatch(/19 Uhr/)
    expect((await sendKiTagesbericht(db, new Date("2026-12-05T18:00:00Z"))).skipped).toBe("Wochenende")
  })
})

describe("KI-Anrufe: Starten-Knopf (Paket 121)", () => {
  it("Tagesbeginn deutscher Zeit (Winter- und Sommerzeit)", () => {
    expect(berlinTagesbeginn(new Date("2026-12-02T10:30:00Z")).toISOString()).toBe("2026-12-01T23:00:00.000Z")
    expect(berlinTagesbeginn(new Date("2026-12-01T23:30:00Z")).toISOString()).toBe("2026-12-01T23:00:00.000Z")
    expect(berlinTagesbeginn(new Date("2026-07-15T21:59:00Z")).toISOString()).toBe("2026-07-14T22:00:00.000Z")
    expect(berlinTagesbeginn(new Date("2026-07-15T22:01:00Z")).toISOString()).toBe("2026-07-15T22:00:00.000Z")
  })
  it("Bot gilt 3 Minuten nach der letzten Anfrage als verbunden", () => {
    const now = Date.parse("2026-12-02T10:00:00Z")
    expect(botOnline(null, now)).toBe(false)
    expect(botOnline("2026-12-02T09:58:30Z", now)).toBe(true)
    expect(botOnline("2026-12-02T09:56:00Z", now)).toBe(false)
  })
})
