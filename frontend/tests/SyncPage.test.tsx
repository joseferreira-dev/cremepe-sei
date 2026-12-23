import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

vi.mock("../src/api", () => ({
  listProcesses: vi.fn(),
  syncBatch: vi.fn(),
  syncProcess: vi.fn(),
  listUnidades: vi.fn(),
  listDistinctTipos: vi.fn(),
}));

import SyncPage from "../src/components/SyncPage";
import { DialogProvider } from "../src/components/ui/Dialog";
import { listProcesses, syncBatch, listUnidades, listDistinctTipos } from "../src/api";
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

const proc = (i: number): Process => ({
  id: `id${i}`,
  numeroSei: `26.17.${String(100000000 + i).padStart(9, "0")}-1`,
  tipo: "Institucional",
  especificacao: `Especificação ${i}`,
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
  sincronizadoEm: "2026-01-01T00:00:00Z",
  tags: [],
  annotations: [],
  createdAt: "2026-01-01T00:00:00Z",
});

beforeEach(() => {
  vi.clearAllMocks();
  (listUnidades as any).mockResolvedValue([]);
  (listDistinctTipos as any).mockResolvedValue([]);
  const pagina = Array.from({ length: 7 }, (_, i) => proc(i));
  (listProcesses as any).mockImplementation((p: any) => {
    const base = { processes: pagina, total: pagina.length, totalPages: 1, buscaAmpliada: false };
    if (p.limit === 1) return Promise.resolve({ processes: [], total: 0, totalPages: 0, buscaAmpliada: false });
    return Promise.resolve(base);
  });
  (syncBatch as any).mockImplementation((ids: string[]) =>
    Promise.resolve({ results: ids.map((id) => ({ id, status: "success", mensagem: "ok" })), total: ids.length }),
  );
});

afterEach(() => cleanup());

describe("SyncPage — sincronizar-tudo (M8)", () => {
  it("congela os ids ANTES de sincronizar (coleta única) e sincroniza todos", async () => {
    render(
      <MemoryRouter>
        <DialogProvider>
          <SyncPage user={user} />
        </DialogProvider>
      </MemoryRouter>,
    );

    const botao = await screen.findByRole("button", { name: /Sincronizar \(7\)/ });
    fireEvent.click(botao);

    // mensagem de sucesso (sem falhas/pulados)
    await screen.findByText("Todos os processos filtrados foram sincronizados com sucesso.");

    // UMA coleta (limit=500): sincronizar durante a paginação mudaria o status
    // das linhas e deslocaria o salto, pulando processos
    const coletas = (listProcesses as any).mock.calls.filter((c: any[]) => c[0]?.limit === 500);
    expect(coletas).toHaveLength(1);

    // todos os ids congelados foram sincronizados, uma vez cada
    const ids = (syncBatch as any).mock.calls.flatMap((c: any[]) => c[0] as string[]);
    expect(ids).toHaveLength(7);
    expect(new Set(ids).size).toBe(7);
  });

  it("mensagem final conta reaberturas e finalizações do lote", async () => {
    (syncBatch as any).mockImplementation((ids: string[]) =>
      Promise.resolve({
        // Transição ligada ao ID (não à posição): o lote quebra em sub-lotes
        // de 5, e marcar por posição duplicaria as contagens.
        results: ids.map((id) => {
          if (id === "id0")
            return { id, status: "success", mensagem: "ok", statusAnterior: "finalizado", statusNovo: "em_andamento" };
          if (id === "id1")
            return { id, status: "success", mensagem: "ok", statusAnterior: "em_andamento", statusNovo: "finalizado" };
          return { id, status: "success", mensagem: "ok" };
        }),
        total: ids.length,
      }),
    );

    render(
      <MemoryRouter>
        <DialogProvider>
          <SyncPage user={user} />
        </DialogProvider>
      </MemoryRouter>,
    );

    const botao = await screen.findByRole("button", { name: /Sincronizar \(7\)/ });
    fireEvent.click(botao);

    await screen.findByText(
      "Todos os processos filtrados foram sincronizados com sucesso. (1 reaberto(s), 1 finalizado(s))",
    );
  });
});
