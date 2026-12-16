import { afterEach, describe, expect, it, vi } from "vitest";
import { listProcesses } from "../src/api";

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

function resposta(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  } as unknown as Response;
}

const base = { processes: [], pagination: { page: 1, limit: 10, total: 0, totalPages: 0 }, buscaAmpliada: false };

afterEach(() => vi.clearAllMocks());

describe("listProcesses — contrato da query string", () => {
  it("multi-tipo vai como lista separada por vírgula (paginação no servidor)", async () => {
    fetchMock.mockResolvedValue(resposta(base));
    await listProcesses({ tipo: "Institucional:Fiscalização,Outro Tipo" });
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain("tipo=Institucional%3AFiscaliza%C3%A7%C3%A3o%2COutro+Tipo");
  });

  it("envia sort/dir e resumo=desatualizado", async () => {
    fetchMock.mockResolvedValue(resposta(base));
    await listProcesses({ sort: "dataAutuacao", dir: "asc", resumo: "desatualizado" });
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain("sort=dataAutuacao");
    expect(url).toContain("dir=asc");
    expect(url).toContain("resumo=desatualizado");
  });

  it("não envia status/tipo quando são 'all' ou ausentes", async () => {
    fetchMock.mockResolvedValue(resposta(base));
    await listProcesses({ status: "all", tipo: "all", resumo: "all" });
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).not.toContain("status=");
    expect(url).not.toContain("tipo=");
    expect(url).not.toContain("resumo=");
  });

  it("devolve total/totalPages do pagination do servidor", async () => {
    fetchMock.mockResolvedValue(
      resposta({ ...base, pagination: { page: 2, limit: 10, total: 42, totalPages: 5 } }),
    );
    const r = await listProcesses({ page: 2 });
    expect(r.total).toBe(42);
    expect(r.totalPages).toBe(5);
  });

  it("resposta de erro carrega status (403 → ApiError com status)", async () => {
    fetchMock.mockResolvedValue(resposta({ error: "Acesso negado." }, 403));
    await expect(listProcesses()).rejects.toMatchObject({ status: 403, message: "Acesso negado." });
  });

  it("401 dispara o evento global de sessão expirada", async () => {
    const ouvinte = vi.fn();
    window.addEventListener("cremepe-unauthorized", ouvinte);
    fetchMock.mockResolvedValue(resposta({ error: "Token inválido." }, 401));
    await expect(listProcesses()).rejects.toMatchObject({ status: 401 });
    expect(ouvinte).toHaveBeenCalledTimes(1);
    window.removeEventListener("cremepe-unauthorized", ouvinte);
  });
});
