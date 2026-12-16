import { describe, expect, it } from "vitest";
import { ehNumeroSeiValido, papelValido, PAPEIS_VALIDOS } from "../src/utils/validacao.js";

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
