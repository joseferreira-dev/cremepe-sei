import { describe, expect, it } from "vitest";
import { aplicarFiltrosAndamentosDocumentos } from "../src/routes/processes.js";

describe("aplicarFiltrosAndamentosDocumentos (M4: filtros combinados)", () => {
  const semDocumento = { not: { contains: "Documento" } };

  it("sem filtros → where intocado", () => {
    const where: Record<string, any> = { statusSistema: "em_andamento" };
    aplicarFiltrosAndamentosDocumentos(where, undefined, undefined);
    expect(where).toEqual({ statusSistema: "em_andamento" });
  });

  it("só andamentos=0 → processo sem nenhum andamento", () => {
    const where: Record<string, any> = {};
    aplicarFiltrosAndamentosDocumentos(where, "0", undefined);
    expect(where.andamentos).toBe("[]");
    expect(where.AND).toBeUndefined();
  });

  it("só documentos=0 → sem menção a Documento", () => {
    const where: Record<string, any> = {};
    aplicarFiltrosAndamentosDocumentos(where, undefined, "0");
    expect(where.andamentos).toEqual(semDocumento);
  });

  it("COMBINADOS: as DUAS condições valem (antes só a de documentos valia)", () => {
    const where: Record<string, any> = {};
    aplicarFiltrosAndamentosDocumentos(where, "0", "0");
    // a igualdade "[]" foi movida para o AND — não pode ser apagada
    expect(where.andamentos).toBeUndefined();
    expect(where.AND).toEqual([{ andamentos: "[]" }, { andamentos: semDocumento }]);
  });

  it("combinado não sobrescreve condições pré-existentes do where", () => {
    const where: Record<string, any> = { AND: [{ resumoIa: { not: null } }] };
    aplicarFiltrosAndamentosDocumentos(where, "0", "0");
    expect(where.AND).toEqual([
      { resumoIa: { not: null } },
      { andamentos: "[]" },
      { andamentos: semDocumento },
    ]);
  });

  it("valores diferentes de '0' são ignorados", () => {
    const where: Record<string, any> = {};
    aplicarFiltrosAndamentosDocumentos(where, "1", "all");
    expect(where).toEqual({});
  });
});
