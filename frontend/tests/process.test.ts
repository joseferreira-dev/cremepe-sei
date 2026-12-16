import { describe, expect, it } from "vitest";
import { ultimoAndamentoVisivel } from "../src/utils/process";
import type { Process } from "../src/types";

const campo = {
  descricao: "Conclusão do processo na unidade",
  dataHora: "11/06/2026 14:16:48",
  usuario: "William",
  unidade: "CREMEPE/PRESI/GABIN",
};

const topoHistorico = {
  descricao: "Assinado Documento 4356964 (Despacho de Andamento)",
  dataHora: "15/06/2026 16:01:07",
  usuario: "Miguel",
  unidade: "CREMEPE/PRESIDENTE",
};

const montar = (andamentos: Process["andamentos"]) =>
  ({ andamentos, ultimoAndamento: campo }) as Pick<Process, "andamentos" | "ultimoAndamento">;

describe("ultimoAndamentoVisivel (lote 5: campo do SEI exclui tipos de evento)", () => {
  it("com histórico → topo do histórico (mesmo que o campo do SEI esteja defasado)", () => {
    const r = ultimoAndamentoVisivel(montar([topoHistorico, campo]));
    expect(r).toBe(topoHistorico);
    expect(r.descricao).toBe("Assinado Documento 4356964 (Despacho de Andamento)");
  });

  it("sem histórico → cai no campo ultimoAndamento", () => {
    const r = ultimoAndamentoVisivel(montar([]));
    expect(r).toBe(campo);
    expect(r.dataHora).toBe("11/06/2026 14:16:48");
  });
});
