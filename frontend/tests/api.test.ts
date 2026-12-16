import { afterEach, describe, expect, it, vi } from "vitest";
import { listProcesses, fetchMe, updateProfile, listDistinctTipos } from "../src/api";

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

afterEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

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

describe("M6: usuário do localStorage sempre atualizado", () => {
  it("fetchMe persiste o usuário devolvido pela API", async () => {
    fetchMock.mockResolvedValue(
      resposta({ id: "u1", name: "Nome Atualizado", email: "a@b", role: "analista" }),
    );
    const u = await fetchMe();
    expect(u.name).toBe("Nome Atualizado");
    expect(JSON.parse(localStorage.getItem("cremepe_user")!)).toMatchObject({
      name: "Nome Atualizado",
      role: "analista",
    });
  });

  it("updateProfile persiste o nome alterado", async () => {
    fetchMock.mockResolvedValue(resposta({ id: "u1", name: "Nome Novo", email: "a@b", role: "admin" }));
    const u = await updateProfile({ name: "Nome Novo" });
    expect(u.name).toBe("Nome Novo");
    expect(JSON.parse(localStorage.getItem("cremepe_user")!)).toMatchObject({ name: "Nome Novo" });
  });
});

describe("listDistinctTipos (L4)", () => {
  it("consulta distinct=tipo no servidor e devolve a lista", async () => {
    fetchMock.mockResolvedValue(resposta({ tipos: ["A", "B"] }));
    const tipos = await listDistinctTipos();
    expect(tipos).toEqual(["A", "B"]);
    expect(String(fetchMock.mock.calls[0][0])).toContain("distinct=tipo");
  });

  it("resposta sem tipos devolve lista vazia", async () => {
    fetchMock.mockResolvedValue(resposta({}));
    await expect(listDistinctTipos()).resolves.toEqual([]);
  });
});
