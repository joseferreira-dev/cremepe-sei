import { describe, expect, it } from "vitest";
import { consolidarLotesAndamentos, isProcessoConcluido, montarUnidadesParaBusca, type Andamento } from "../src/services/sei.js";

const and = (id: string): Andamento => ({
  IdAndamento: id,
  Descricao: `Andamento ${id}`,
  DataHora: "01/01/2026 10:00:00",
  Usuario: null,
  Unidade: null,
});

describe("consolidarLotesAndamentos (H2: busca parcial do SEI)", () => {
  const rejeitado = (motivo: string): PromiseSettledResult<Andamento[]> => ({
    status: "rejected",
    reason: new Error(motivo),
  });

  it("todos os lotes ok → completo e concatenados na ordem", () => {
    const r = consolidarLotesAndamentos([
      { status: "fulfilled", value: [and("1"), and("2")] },
      { status: "fulfilled", value: [and("3")] },
    ]);
    expect(r.completo).toBe(true);
    expect(r.andamentos.map((a) => a.IdAndamento)).toEqual(["1", "2", "3"]);
  });

  it("lote rejeitado (timeout) → incompleto, preservando o que veio", () => {
    const r = consolidarLotesAndamentos([
      { status: "fulfilled", value: [and("1")] },
      rejeitado("timeout de 12s"),
      { status: "fulfilled", value: [and("2")] },
    ]);
    expect(r.completo).toBe(false);
    expect(r.andamentos.map((a) => a.IdAndamento)).toEqual(["1", "2"]);
  });

  it("lote fulfilled vazio (fault SEI de unidade sem o processo) é normal → completo", () => {
    const r = consolidarLotesAndamentos([
      { status: "fulfilled", value: [] },
      { status: "fulfilled", value: [and("1")] },
    ]);
    expect(r.completo).toBe(true);
    expect(r.andamentos).toHaveLength(1);
  });

  it("todos rejeitados → incompleto e vazio", () => {
    const r = consolidarLotesAndamentos([rejeitado("a"), rejeitado("b")]);
    expect(r.completo).toBe(false);
    expect(r.andamentos).toEqual([]);
  });
});

const u = (id: string, sigla: string) => ({ id, sigla, descricao: sigla });

describe("isProcessoConcluido", () => {
  it("com unidades abertas não está concluído", () => {
    expect(
      isProcessoConcluido([u("1", "CREMEPE/A")], { descricao: "Conclusão do processo na unidade" }, [], [], new Map()),
    ).toBe(false);
  });

  it("sem unidades e último andamento de conclusão → concluído", () => {
    expect(
      isProcessoConcluido([], { descricao: "Conclusão do processo na unidade" }, [], [], new Map()),
    ).toBe(true);
  });

  it("sem unidades e sem conclusão → não concluído", () => {
    expect(isProcessoConcluido([], { descricao: "Processo recebido na unidade" }, [], [], new Map())).toBe(false);
  });

  it("herança: TODOS os pais finalizados e SEM unidades abertas → concluído", () => {
    const relacionados = [{ numero: "26.17.000000001-1" }];
    const anexados: { numero: string }[] = [];
    const pais = new Map([["26.17.000000001-1", "finalizado"]]);
    expect(
      isProcessoConcluido([], { descricao: "Processo recebido na unidade" }, relacionados, anexados, pais),
    ).toBe(true);
  });

  it("REGRESSÃO: herança NÃO fecha processo com unidades abertas (26.17.000011943-0 aberto na ASJUR com pai finalizado)", () => {
    const relacionados = [{ numero: "26.17.000000001-1" }];
    const anexados: { numero: string }[] = [];
    const pais = new Map([["26.17.000000001-1", "finalizado"]]);
    expect(
      isProcessoConcluido(
        [u("1", "CREMEPE/PRESI/ASJUR")],
        { descricao: "Processo recebido na unidade" },
        relacionados,
        anexados,
        pais,
      ),
    ).toBe(false);
  });

  it("herança parcial (pai em andamento) → cai nos critérios normais", () => {
    const relacionados = [{ numero: "26.17.000000001-1" }];
    const anexados: { numero: string }[] = [];
    const pais = new Map([["26.17.000000001-1", "em_andamento"]]);
    expect(
      isProcessoConcluido([u("1", "CREMEPE/A")], { descricao: "Conclusão do processo na unidade" }, relacionados, anexados, pais),
    ).toBe(false);
  });

  it("anexado não conta como pai (relacionado que também é anexado é filho)", () => {
    const relacionados = [{ numero: "26.17.000000002-2" }];
    const anexados = [{ numero: "26.17.000000002-2" }];
    const pais = new Map([["26.17.000000002-2", "finalizado"]]);
    // sem pais (só filho) → herança não aplica → sem unidades e sem conclusão
    expect(isProcessoConcluido([], { descricao: "Processo recebido na unidade" }, relacionados, anexados, pais)).toBe(false);
  });
});

describe("montarUnidadesParaBusca", () => {
  const todas = [
    { IdUnidade: "1", Sigla: "CREMEPE/A", Descricao: "A" },
    { IdUnidade: "2", Sigla: "CREMEPE/B", Descricao: "B" },
    { IdUnidade: "1", Sigla: "CREMEPE/A", Descricao: "A" }, // duplicada
  ];

  it("sem preferências → todas as unidades, deduplicadas", () => {
    const r = montarUnidadesParaBusca(null, [], todas);
    expect(r.map((x) => x.IdUnidade)).toEqual(["1", "2"]);
  });

  it("ordem: unidadeSincronizacao → abertas → todas, sem repetir", () => {
    const abertas = [{ id: "3", sigla: "CREMEPE/C", descricao: "C" }];
    const r = montarUnidadesParaBusca(JSON.stringify([{ id: "1" }]), abertas, todas);
    expect(r.map((x) => x.IdUnidade)).toEqual(["1", "3", "2"]);
  });

  it("unidadeSincronizacao não-JSON é tratada como id único", () => {
    const r = montarUnidadesParaBusca("id-solto", [], []);
    expect(r.map((x) => x.IdUnidade)).toEqual(["id-solto"]);
  });
});
