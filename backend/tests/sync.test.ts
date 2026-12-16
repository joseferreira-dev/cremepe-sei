import { describe, expect, it } from "vitest";
import { syncSemAlteracoes } from "../src/routes/processes.js";

const base = {
  andamentoMudou: false,
  vinculosMudaram: false,
  paiFinalizado: false,
  andamentosNovos: false,
  concluido: true,
  statusFinalizado: true,
};

describe("syncSemAlteracoes (early-return do syncProcesso)", () => {
  it("nada mudou e status está consistente → pode pular", () => {
    expect(syncSemAlteracoes(base)).toBe(true);
  });

  it("novo andamento ou vínculos alterados → atualiza", () => {
    expect(syncSemAlteracoes({ ...base, andamentoMudou: true })).toBe(false);
    expect(syncSemAlteracoes({ ...base, vinculosMudaram: true })).toBe(false);
    expect(syncSemAlteracoes({ ...base, andamentosNovos: true })).toBe(false);
  });

  it("pai finalizado → atualiza (herança)", () => {
    expect(syncSemAlteracoes({ ...base, paiFinalizado: true })).toBe(false);
  });

  it("status divergente de concluido → atualiza", () => {
    expect(syncSemAlteracoes({ ...base, statusFinalizado: false })).toBe(false); // concluído mas não finalizado
    expect(syncSemAlteracoes({ ...base, concluido: false })).toBe(false); // finalizado mas não concluído
  });

  it("M3: reabertura por pai aberto (filho finalizado, NÃO concluído) NÃO é pulada", () => {
    // Cenário da auditoria: processo finalizado manualmente é anexado por um
    // processo aberto e nada mais muda. `concluido=false` diverge de
    // `statusFinalizado=true` → o update roda e reabre (paiAberto → em_andamento).
    expect(
      syncSemAlteracoes({ ...base, concluido: false, statusFinalizado: true }),
    ).toBe(false);
  });

  it("M3: filho CONCLUÍDO com pai aberto permanece finalizado (DOCS §status)", () => {
    // DOCS: 'finalizado se concluído ou pai finalizado; senão... reabre' —
    // com concluido=true o status permanece finalizado, então pular é correto.
    expect(
      syncSemAlteracoes({ ...base, concluido: true, statusFinalizado: true }),
    ).toBe(true);
  });
});
