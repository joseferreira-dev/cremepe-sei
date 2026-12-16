import { describe, expect, it } from "vitest";
import { ehNumeroSeiValido, papelValido, normalizarTagIds, PAPEIS_VALIDOS, LIMITE_TAGS_PROCESSO } from "../src/utils/validacao.js";

describe("ehNumeroSeiValido", () => {
  it("aceita o formato SEI NN.N(1-3).NNNNNNNNN-N", () => {
    expect(ehNumeroSeiValido("26.17.000006335-4")).toBe(true);
    expect(ehNumeroSeiValido("26.0.000009376-8")).toBe(true);
    expect(ehNumeroSeiValido("23.6.000003006-0")).toBe(true);
    expect(ehNumeroSeiValido(" 25.17.000011164-2 ")).toBe(true); // trim
  });

  it("rejeita lixo, injeção XML e formatos quebrados", () => {
    const invalidos: unknown[] = [
      "",
      "   ",
      "abc",
      "26.17.000006335",
      "26.17.000006335-44",
      "26.17.000006335-4 extra",
      "26.17000006335-4",
      "<script>alert(1)</script>",
      "26.17.000006335-4<?xml version='1.0'?>",
      null,
      undefined,
      123,
    ];
    for (const v of invalidos) expect(ehNumeroSeiValido(v), String(v)).toBe(false);
  });
});

describe("papelValido", () => {
  it("aceita apenas os três papéis do sistema", () => {
    for (const p of PAPEIS_VALIDOS) expect(papelValido(p)).toBe(true);
    for (const p of ["Assistente", "GESTOR", "root", "protocolo", "", null, undefined, 42]) {
      expect(papelValido(p), String(p)).toBe(false);
    }
  });
});

describe("normalizarTagIds (PUT /processos/:id)", () => {
  it("lista válida é aceita, deduplicada e preservada na ordem", () => {
    const r = normalizarTagIds(["t1", "t2", "t1", "t3"]);
    expect(r).toEqual({ ok: true, ids: ["t1", "t2", "t3"] });
  });

  it("lista vazia é aceita (limpar todas as tags)", () => {
    expect(normalizarTagIds([])).toEqual({ ok: true, ids: [] });
  });

  it("não-array é rejeitado", () => {
    for (const v of [null, undefined, "t1", 42, { tagIds: ["t1"] }]) {
      const r = normalizarTagIds(v);
      expect(r.ok, JSON.stringify(v)).toBe(false);
    }
  });

  it("itens não-string ou vazios são rejeitados", () => {
    for (const v of [["t1", 2], ["t1", ""], ["t1", "  "], [null]]) {
      const r = normalizarTagIds(v);
      expect(r.ok, JSON.stringify(v)).toBe(false);
    }
  });

  it(`acima de ${LIMITE_TAGS_PROCESSO} tags é rejeitado`, () => {
    const muitas = Array.from({ length: LIMITE_TAGS_PROCESSO + 1 }, (_, i) => `t${i}`);
    const r = normalizarTagIds(muitas);
    expect(r.ok).toBe(false);
  });
});
