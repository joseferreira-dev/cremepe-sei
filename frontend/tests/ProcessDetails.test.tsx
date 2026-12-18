import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor, within, cleanup } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";

vi.mock("../src/api", () => ({
  getProcess: vi.fn(),
  listAnnotations: vi.fn(),
  createAnnotation: vi.fn(),
  updateAnnotation: vi.fn(),
  deleteAnnotation: vi.fn(),
  syncProcess: vi.fn(),
  updateProcess: vi.fn(),
  generateSummary: vi.fn(),
  saveSummary: vi.fn(),
  getResumoFonte: vi.fn(),
  listTags: vi.fn(),
  deleteProcess: vi.fn(),
  findProcessByNumero: vi.fn(),
  createProcess: vi.fn(),
  listProcessosPai: vi.fn(),
  registrarExportacao: vi.fn(),
  listUnidades: vi.fn(),
}));

import ProcessDetails from "../src/components/ProcessDetails";
import { DialogProvider } from "../src/components/ui/Dialog";
import { getProcess, listAnnotations, listProcessosPai, generateSummary, createAnnotation, listUnidades } from "../src/api";
import type { Process, User } from "../src/types";

const user = {
  id: "u1",
  name: "Admin",
  email: "admin@cremepe.org.br",
  role: "admin",
  authSource: "local",
  active: true,
  createdAt: "2026-01-01T00:00:00Z",
} as User;

function processo(numeroSei: string, resumoIa: string): Process {
  return {
    id: numeroSei,
    numeroSei,
    tipo: "Institucional",
    especificacao: "Especificação",
    dataAutuacao: "01/01/2026",
    nivelAcesso: "Público",
    linkSei: "",
    assuntos: [],
    interessados: [],
    unidadeAtual: { id: "1", sigla: "CREMEPE/PRESI/GABIN", descricao: "" },
    unidades: [],
    andamentos: [],
    procedimentosRelacionados: [],
    procedimentosAnexados: [],
    ultimoAndamento: { descricao: "", dataHora: "", usuario: "", unidade: "" },
    status: "em_andamento",
    resumoIa,
    sincronizadoEm: "2026-01-01T00:00:00Z",
    tags: [],
    annotations: [],
    createdAt: "2026-01-01T00:00:00Z",
  };
}

function diferido<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

let navegar: (to: string) => void = () => {};

function Rota() {
  navegar = useNavigate();
  return (
    <Routes>
      <Route path="/processo/:id" element={<ProcessDetails user={user} />} />
    </Routes>
  );
}

function renderDetalhe() {
  return render(
    <MemoryRouter initialEntries={["/processo/aaa"]}>
      <DialogProvider>
        <Rota />
      </DialogProvider>
    </MemoryRouter>,
  );
}

const NUM_A = "26.17.000000001-1";
const NUM_B = "26.17.000000002-2";
const PLACEHOLDER = "Processo não encontrado ou carregando…";

/** O número aparece no breadcrumb E no cabeçalho — usa as variantes All. */
const presente = async (numero: string) => {
  await waitFor(() => expect(screen.getAllByText(numero).length).toBeGreaterThan(0));
};
const ausente = (numero: string) => expect(screen.queryAllByText(numero)).toHaveLength(0);

beforeEach(() => {
  vi.clearAllMocks();
  (listAnnotations as any).mockResolvedValue([]);
  (listProcessosPai as any).mockResolvedValue([]);
  (listUnidades as any).mockResolvedValue([]);
});

afterEach(() => {
  cleanup(); // sem globals do Vitest o auto-cleanup não é registrado
  navegar = () => {};
});

describe("ProcessDetails — troca de processo (C1/C2)", () => {
  it("C1: resposta do processo ANTERIOR é descartada na troca rápida (nunca renderiza A em B)", async () => {
    const pendenteA = diferido<Process>();
    (getProcess as any).mockImplementation((id: string) =>
      id === "aaa" ? pendenteA.promise : Promise.resolve(processo(NUM_B, "Resumo de B")),
    );

    renderDetalhe();
    expect(screen.getByText(PLACEHOLDER)).toBeTruthy();

    // troca para B antes de A terminar de carregar
    navegar("/processo/bbb");

    // a resposta LENTA de A chega depois da troca — tem de ser ignorada
    pendenteA.resolve(processo(NUM_A, "Resumo de A"));

    await presente(NUM_B);
    ausente(NUM_A);
    expect(screen.getByText("Resumo de B")).toBeTruthy();
  });

  it("C2: preview gerado em A não vaza para B (modal e conteúdo resetados)", async () => {
    (getProcess as any).mockImplementation((id: string) =>
      Promise.resolve(processo(id === "aaa" ? NUM_A : NUM_B, id === "aaa" ? "Resumo de A" : "Resumo de B")),
    );
    (generateSummary as any).mockResolvedValue({ resumo: "Novo resumo gerado de A", textoFonte: "fonte A" });

    renderDetalhe();
    await presente(NUM_A);

    // gera o preview em A (A já tem resumo → tela de comparação)
    fireEvent.click(screen.getByText("Regenerar Resumo"));
    const modal = screen.getByText("Gerar Resumo com IA").closest(".fixed") as HTMLElement;
    fireEvent.change(within(modal).getByPlaceholderText("Cole ou digite o conteúdo do processo aqui…"), {
      target: { value: "conteudo do processo A" },
    });
    const submit = within(modal).getAllByRole("button").find((b) => b.textContent?.trim() === "Gerar Resumo")!;
    fireEvent.click(submit);
    await screen.findByText("Comparação de Resumos");
    expect(screen.getByText("Novo resumo gerado de A")).toBeTruthy();

    // navega para B com o preview aberto
    navegar("/processo/bbb");
    await presente(NUM_B);

    // C2: nada de A sobrevive em B
    expect(screen.queryByText("Comparação de Resumos")).toBeNull();
    expect(screen.queryByText("Novo resumo gerado de A")).toBeNull();
    expect(screen.queryByPlaceholderText("Cole ou digite o conteúdo do processo aqui…")).toBeNull();
    expect(screen.getByText("Resumo de B")).toBeTruthy();
  });

  it("C2: modal de upload aberto é fechado na troca de processo", async () => {
    (getProcess as any).mockImplementation((id: string) =>
      Promise.resolve(processo(id === "aaa" ? NUM_A : NUM_B, id === "aaa" ? "Resumo de A" : "Resumo de B")),
    );

    renderDetalhe();
    await presente(NUM_A);

    fireEvent.click(screen.getByText("Regenerar Resumo"));
    expect(screen.getByText("Gerar Resumo com IA")).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("Cole ou digite o conteúdo do processo aqui…"), {
      target: { value: "rascunho digitado em A" },
    });

    navegar("/processo/bbb");
    await presente(NUM_B);

    expect(screen.queryByText("Gerar Resumo com IA")).toBeNull();
    expect(screen.queryByText("rascunho digitado em A")).toBeNull();
  });

  it("M4: 'Salvar Anotação' com duplo clique cria UMA anotação", async () => {
    (getProcess as any).mockImplementation((id: string) =>
      Promise.resolve(processo(id === "aaa" ? NUM_A : NUM_B, "Resumo")),
    );
    let confirmar!: (v: unknown) => void;
    (createAnnotation as any).mockImplementation(
      () => new Promise((res) => { confirmar = res; }),
    );

    renderDetalhe();
    await presente(NUM_A);

    fireEvent.change(
      screen.getByPlaceholderText("Digite uma anotação, observação ou sugestão de encaminhamento…"),
      { target: { value: "nova anotação" } },
    );
    const botao = screen.getByRole("button", { name: "Salvar Anotação" });
    fireEvent.click(botao);
    fireEvent.click(botao); // segundo clique cai no botão desabilitado/guarda

    expect((createAnnotation as any).mock.calls.length).toBe(1);

    confirmar({ id: "ann1", processId: "aaa", userId: "u1", userName: "A", content: "nova anotação", createdAt: "" });
    await screen.findByText("nova anotação");
    expect((createAnnotation as any).mock.calls.length).toBe(1);
  });

  it("lote 5: card de último andamento mostra o TOPO DO HISTÓRICO (campo do SEI defasado)", async () => {
    const p = processo(NUM_A, "Resumo");
    p.ultimoAndamento = {
      descricao: "Conclusão do processo na unidade",
      dataHora: "11/06/2026 14:16:48",
      usuario: "William Wilker",
      unidade: "CREMEPE/PRESI/GABIN",
    };
    p.andamentos = [
      {
        id: "a2",
        descricao: "Movimentação mais recente (histórico)",
        dataHora: "15/06/2026 16:01:07",
        usuario: "Miguel Arcanjo",
        unidade: "CREMEPE/PRESIDENTE",
      },
      {
        id: "a1",
        descricao: "Conclusão do processo na unidade",
        dataHora: "11/06/2026 14:16:48",
        usuario: "William Wilker",
        unidade: "CREMEPE/PRESI/GABIN",
      },
    ];
    (getProcess as any).mockResolvedValue(p);

    renderDetalhe();
    await presente(NUM_A);

    expect(screen.getByText("Movimentação mais recente (histórico)")).toBeTruthy();
    // o campo defasado do SEI NÃO aparece no card (o histórico é mais novo)
    expect(screen.queryByText("Conclusão do processo na unidade")).toBeNull();
  });

  it("unidades fechadas ganham o NOME pelo catálogo do SEI (andamentos guardam só a sigla)", async () => {
    const p = processo(NUM_A, "Resumo");
    p.status = "em_andamento";
    p.unidades = [{ id: "110002090", sigla: "CREMEPE/PRESI/ASJUR", descricao: "ASSESSORIA JURÍDICA DO CREMEPE" }];
    p.andamentos = [
      {
        id: "a2",
        descricao: "Processo recebido na unidade",
        dataHora: "28/10/2026 11:11:15",
        usuario: "Davi",
        unidade: "CREMEPE/PRESI/ASJUR",
      },
      {
        id: "a1",
        descricao: "Registro de documento externo",
        dataHora: "27/10/2026 09:00:00",
        usuario: "Protocolo",
        unidade: "CREMEPE/SECRET. G./PROTOCOLO", // fechada: andamento só tem a sigla
      },
    ];
    (getProcess as any).mockResolvedValue(p);
    (listUnidades as any).mockResolvedValue([
      { id: "3", sigla: "CREMEPE/SECRET. G./PROTOCOLO", descricao: "SETOR DE PROTOCOLO E ARQUIVO DO CREMEPE" },
      { id: "1", sigla: "CREMEPE/PRESI/ASJUR", descricao: "ASSESSORIA JURÍDICA DO CREMEPE" },
    ]);

    renderDetalhe();
    await presente(NUM_A);

    // unidade fechada (só-sigla no andamento) agora mostra o nome via catálogo
    await screen.findByText("SETOR DE PROTOCOLO E ARQUIVO DO CREMEPE");
    expect(screen.getByText("ASSESSORIA JURÍDICA DO CREMEPE")).toBeTruthy();
  });
});
