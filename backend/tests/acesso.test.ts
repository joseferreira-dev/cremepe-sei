import { describe, expect, it } from "vitest";
import { siglasDoProcesso, verificarAcessoProcesso } from "../src/routes/processes.js";

const proc = (unidades: string[], unidadeAtual: string | null = null) => ({
  nivelAcesso: "Restrito",
  unidades: JSON.stringify(unidades.map((sigla) => ({ id: "1", sigla, descricao: "" }))),
  unidadeAtual: unidadeAtual ? JSON.stringify({ id: "1", sigla: unidadeAtual, descricao: "" }) : null,
});

describe("siglasDoProcesso", () => {
  it("mescla unidades e unidadeAtual", () => {
    expect(siglasDoProcesso(proc(["CREMEPE/A"], "CREMEPE/B"))).toEqual(["CREMEPE/A", "CREMEPE/B"]);
  });

  it("sem unidadeAtual ou sem unidades → vazio", () => {
    expect(siglasDoProcesso(proc(["CREMEPE/A"]))).toEqual(["CREMEPE/A"]);
    expect(siglasDoProcesso({ nivelAcesso: null, unidades: "[]", unidadeAtual: null })).toEqual([]);
  });
});

describe("verificarAcessoProcesso", () => {
  it("admin e analista veem qualquer processo", () => {
    expect(verificarAcessoProcesso(proc(["CREMEPE/X"]), "admin", []).permitido).toBe(true);
    expect(verificarAcessoProcesso(proc(["CREMEPE/X"]), "analista", []).permitido).toBe(true);
    expect(verificarAcessoProcesso(proc([]), "analista", []).permitido).toBe(true);
  });

  it("assistente: acesso apenas com sobreposição de unidades", () => {
    expect(verificarAcessoProcesso(proc(["CREMEPE/X"]), "assistente", ["CREMEPE/X"]).permitido).toBe(true);
    const negado = verificarAcessoProcesso(proc(["CREMEPE/Y"]), "assistente", ["CREMEPE/X"]);
    expect(negado.permitido).toBe(false);
    expect(negado.motivo).toBeTruthy();
    // unidadeAtual conta como vínculo (mesma regra das listagens pós-§21)
    expect(verificarAcessoProcesso(proc([], "CREMEPE/X"), "assistente", ["CREMEPE/X"]).permitido).toBe(true);
  });

  it("papel desconhecido no banco é tratado como assistente (fail-closed)", () => {
    expect(verificarAcessoProcesso(proc(["CREMEPE/X"]), "gestor", ["CREMEPE/X"]).permitido).toBe(true);
    expect(verificarAcessoProcesso(proc(["CREMEPE/Y"]), "gestor", ["CREMEPE/X"]).permitido).toBe(false);
    expect(verificarAcessoProcesso(proc(["CREMEPE/X"]), "root", []).permitido).toBe(false);
  });
});
