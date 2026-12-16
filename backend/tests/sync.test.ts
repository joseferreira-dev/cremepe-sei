import { describe, expect, it } from "vitest";
import { syncSemAlteracoes, deveBuscarHistorico } from "../src/routes/processes.js";

describe("deveBuscarHistorico (lote 5: eventos que o campo do SEI não conta)", () => {
  const base = { andamentoMudou: false, andamentosVazios: false, forcar: false };
  const agora = Date.UTC(2026, 11, 16); // 16/12/2026

  it("sem mudança e sincronizado há menos de 7 dias → não busca", () => {
    expect(deveBuscarHistorico({ ...base, sincronizadoEm: agora - 6 * 86400e3, agora })).toBe(false);
  });

  it("sincronização com MAIS de 7 dias → busca (eventos não contados pelo campo do SEI)", () => {
    expect(deveBuscarHistorico({ ...base, sincronizadoEm: agora - 8 * 86400e3, agora })).toBe(true);
    // fronteira: exatamente 7 dias ainda não busca
    expect(deveBuscarHistorico({ ...base, sincronizadoEm: agora - 7 * 86400e3, agora })).toBe(false);
  });

  it("mudança detectada, histórico vazio ou sync forçado → busca mesmo fresco", () => {
    const fresco = { sincronizadoEm: agora, agora };
    expect(deveBuscarHistorico({ ...base, andamentoMudou: true, ...fresco })).toBe(true);
    expect(deveBuscarHistorico({ ...base, andamentosVazios: true, ...fresco })).toBe(true);
    expect(deveBuscarHistorico({ ...base, forcar: true, ...fresco })).toBe(true);
  });

  it("sem data de sincronização válida → busca (nada confiável para pular)", () => {
    expect(deveBuscarHistorico({ ...base, sincronizadoEm: null, agora })).toBe(true);
    expect(deveBuscarHistorico({ ...base, sincronizadoEm: "data-invalida", agora })).toBe(true);
  });
});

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
