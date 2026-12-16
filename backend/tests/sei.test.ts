import { describe, expect, it } from "vitest";
import { isProcessoConcluido, montarUnidadesParaBusca } from "../src/services/sei.js";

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

  it("herança: TODOS os pais finalizados → concluído, mesmo com unidades abertas", () => {
    const relacionados = [{ numero: "26.17.000000001-1" }];
    const anexados: { numero: string }[] = [];
    const pais = new Map([["26.17.000000001-1", "finalizado"]]);
    expect(
      isProcessoConcluido([u("1", "CREMEPE/A")], { descricao: "Processo recebido na unidade" }, relacionados, anexados, pais),
    ).toBe(true);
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
