import { describe, expect, it } from "vitest";
import { unidadesDeHistorico } from "../src/routes/processes.js";

describe("unidadesDeHistorico", () => {
  it("extrai do formato bruto do SEI (Unidade aninhada), deduplicando por IdUnidade", () => {
    const r = unidadesDeHistorico([
      { Unidade: { IdUnidade: "10", Sigla: "CREMEPE/A", Descricao: "SETOR A" } },
      { Unidade: { IdUnidade: "10", Sigla: "CREMEPE/A", Descricao: "SETOR A" } },
      { Unidade: { IdUnidade: "20", Sigla: "CREMEPE/B", Descricao: "SETOR B" } },
    ]);
    expect(r).toEqual([
      { id: "10", sigla: "CREMEPE/A", descricao: "SETOR A" },
      { id: "20", sigla: "CREMEPE/B", descricao: "SETOR B" },
    ]);
  });

  it("extrai do formato armazenado em processes.andamentos ({unidade: sigla}) com id vazio", () => {
    const r = unidadesDeHistorico([
      { unidade: "CREMEPE/C" },
      { unidade: "CREMEPE/C" },
      { unidade: "" },
      { unidade: "   " },
      { descricao: "linha sem unidade" },
    ]);
    expect(r).toEqual([{ id: "", sigla: "CREMEPE/C", descricao: "" }]);
  });

  it("mistura os dois formatos sem duplicar a mesma unidade lógica", () => {
    const r = unidadesDeHistorico([
      { Unidade: { IdUnidade: "10", Sigla: "CREMEPE/A", Descricao: "SETOR A" } },
      { unidade: "CREMEPE/B" },
    ]);
    expect(r.map((u) => u.sigla)).toEqual(["CREMEPE/A", "CREMEPE/B"]);
  });

  it("lista vazia → vazia", () => {
    expect(unidadesDeHistorico([])).toEqual([]);
  });
});
