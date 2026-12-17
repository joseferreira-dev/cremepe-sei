import { describe, expect, it } from "vitest";
import { unidadesDeHistorico, unidadesGravadas } from "../src/routes/processes.js";

const ab = (id: string, sigla: string) => ({ id, sigla, descricao: "" });

describe("unidadesGravadas (coluna UNIDADES da listagem)", () => {
  it("finalizado → histórico (prioriza o percurso, mesmo com abertas residuais do SEI)", () => {
    const abertas = [ab("1", "CREMEPE/PRESI/ASJUR")]; // SEI ainda aberto (herança)
    const historico = [
      ab("", "CREMEPE/SECRET. G./PROTOCOLO"),
      ab("", "CREMEPE/SECRET. G./SEATE"),
      ab("", "CREMEPE/PRESI/ASJUR"),
    ];
    const r = unidadesGravadas("finalizado", abertas, historico);
    expect(r.map((u) => u.sigla)).toEqual([
      "CREMEPE/SECRET. G./PROTOCOLO",
      "CREMEPE/SECRET. G./SEATE",
      "CREMEPE/PRESI/ASJUR",
    ]);
  });

  it("finalizado sem histórico → mantém as abertas", () => {
    const r = unidadesGravadas("finalizado", [ab("1", "CREMEPE/A")], []);
    expect(r.map((u) => u.sigla)).toEqual(["CREMEPE/A"]);
  });

  it("em aberto → abertas do SEI (histórico fica para a exibição no detalhe)", () => {
    const abertas = [ab("1", "CREMEPE/A")];
    const historico = [ab("", "CREMEPE/B"), ab("", "CREMEPE/A")];
    expect(unidadesGravadas("em_andamento", abertas, historico).map((u) => u.sigla)).toEqual(["CREMEPE/A"]);
  });

  it("em aberto sem abertas → histórico (fallback)", () => {
    const r = unidadesGravadas("em_andamento", [], [ab("", "CREMEPE/B")]);
    expect(r.map((u) => u.sigla)).toEqual(["CREMEPE/B"]);
  });
});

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
