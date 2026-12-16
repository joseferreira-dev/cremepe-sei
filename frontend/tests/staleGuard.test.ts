import { describe, expect, it } from "vitest";
import { criarGuardaResposta } from "../src/utils/staleGuard";

describe("criarGuardaResposta (guarda de resposta obsoleta)", () => {
  it("proxima avança a rodada; só a mais recente está vigente", () => {
    const g = criarGuardaResposta();
    const a = g.proxima();
    expect(g.vigente(a)).toBe(true);

    const b = g.proxima();
    expect(g.vigente(a)).toBe(false); // resposta da rodada anterior é descartada
    expect(g.vigente(b)).toBe(true);
  });

  it("atual não avança a rodada (handlers validam sem invalidar os fetches)", () => {
    const g = criarGuardaResposta();
    const a = g.proxima();
    expect(g.atual()).toBe(a);
    expect(g.atual()).toBe(a);
    expect(g.vigente(a)).toBe(true);
  });

  it("múltiplas rodadas consecutivas mantêm apenas a última válida", () => {
    const g = criarGuardaResposta();
    const ids = [g.proxima(), g.proxima(), g.proxima(), g.proxima()];
    expect(ids.filter((id) => g.vigente(id))).toEqual([ids[3]]);
  });
});
