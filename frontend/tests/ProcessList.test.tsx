import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

vi.mock("../src/api", () => ({
  listProcesses: vi.fn(),
  listUnidades: vi.fn(),
  listDistinctTipos: vi.fn(),
}));

import ProcessList from "../src/components/ProcessList";
import { DialogProvider } from "../src/components/ui/Dialog";
import { listProcesses, listUnidades, listDistinctTipos } from "../src/api";

const vazio = { processes: [], total: 0, totalPages: 0, buscaAmpliada: false };

const renderList = (
  props: { onlyWithoutResumo?: boolean; onlyStaleResumo?: boolean } = {},
  entry = "/processos",
) =>
  render(
    <MemoryRouter initialEntries={[entry]}>
      <DialogProvider>
        <ProcessList {...props} />
      </DialogProvider>
    </MemoryRouter>,
  );

beforeEach(() => {
  vi.clearAllMocks();
  (listUnidades as any).mockResolvedValue([]);
  (listDistinctTipos as any).mockResolvedValue([]);
});
afterEach(() => cleanup());

describe("ProcessList", () => {
  it("M5: falha na listagem mostra ERRO, não 'nenhum processo'", async () => {
    (listProcesses as any).mockRejectedValue(new Error("boom"));
    renderList();
    await screen.findByText("Erro ao carregar a listagem. Recarregue a página.");
    expect(screen.queryByText("Nenhum processo encontrado com os filtros aplicados.")).toBeNull();
  });

  it("aba Desatualizados envia resumo=desatualizado com sort/dir do servidor", async () => {
    (listProcesses as any).mockResolvedValue(vazio);
    renderList({ onlyStaleResumo: true });
    await waitFor(() => expect((listProcesses as any).mock.calls.length).toBeGreaterThan(0));
    const params = (listProcesses as any).mock.calls[0][0];
    expect(params.resumo).toBe("desatualizado");
    expect(params.sort).toBe("createdAt");
    expect(params.dir).toBe("desc");
  });

  it("aba Sem Resumo envia resumo=0", async () => {
    (listProcesses as any).mockResolvedValue(vazio);
    renderList({ onlyWithoutResumo: true });
    await waitFor(() => expect((listProcesses as any).mock.calls.length).toBeGreaterThan(0));
    expect((listProcesses as any).mock.calls[0][0].resumo).toBe("0");
  });

  it("L7: lê filtros iniciais da URL (KPIs do Dashboard: ?status & ?resumo)", async () => {
    (listProcesses as any).mockResolvedValue(vazio);
    renderList({}, "/processos?status=finalizado&resumo=1");
    await waitFor(() => expect((listProcesses as any).mock.calls.length).toBeGreaterThan(0));
    const params = (listProcesses as any).mock.calls[0][0];
    expect(params.status).toBe("finalizado");
    expect(params.resumo).toBe("1");
  });

  it("L7: sem parâmetros na URL → filtros neutros", async () => {
    (listProcesses as any).mockResolvedValue(vazio);
    renderList({}, "/processos");
    await waitFor(() => expect((listProcesses as any).mock.calls.length).toBeGreaterThan(0));
    const params = (listProcesses as any).mock.calls[0][0];
    expect(params.status).toBe("all");
    expect(params.resumo).toBe("all");
  });
});
