import { describe, expect, it } from "vitest"
import { dublettenOrt } from "./dubletten-hinweis"

describe("dublettenOrt", () => {
  it("nennt den Kunden der Kanzlei-Kampagne und zugeordnete Kunden ohne Doppelte", () => {
    expect(dublettenOrt({ kunde: "Kanzlei A", kampagne: "SFA Hamburg", zuordnungen: ["Kanzlei A", "Kanzlei B"] })).toBe("Kanzlei A, Kanzlei B")
  })
  it("nennt die Kampagne, wenn kein Kunde dahintersteht (Pool)", () => {
    expect(dublettenOrt({ kunde: null, kampagne: "KS24 - Region Nord", zuordnungen: [] })).toBe("Kampagne „KS24 - Region Nord“")
  })
  it("ohne Kampagne", () => {
    expect(dublettenOrt({ kunde: null, kampagne: null, zuordnungen: [] })).toBe("ohne Kampagne")
  })
})
