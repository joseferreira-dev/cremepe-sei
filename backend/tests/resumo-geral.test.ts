import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import jwt from "jsonwebtoken";
import { env } from "../src/config/env.js";

vi.mock("../src/db/prisma.js", () => {
  const prisma: any = {
    user: { findUnique: vi.fn() },
    userUnit: { findMany: vi.fn() },
    $queryRawUnsafe: vi.fn(),
    $queryRaw: vi.fn(),
  };
  return { prisma };
});

import processesRouter from "../src/routes/processes.js";
import { prisma } from "../src/db/prisma.js";

const ADMIN = {
  id: "admin1",
  email: "admin@cremepe.org.br",
  role: "admin",
  active: true,
  username: "admin",
  name: "Admin",
  createdAt: "2026-01-01T00:00:00Z",
};

const ASSISTENTE = {
  id: "asu1",
  email: "asu@cremepe.org.br",
  role: "assistente",
  active: true,
  username: "asu",
  name: "Assistente",
  createdAt: "2026-01-01T00:00:00Z",
};

const app = express();
app.use(express.json());
app.use("/", processesRouter);

const token = (role = "admin", id = "admin1") =>
  jwt.sign({ userId: id, email: "x@y", role }, env.JWT_SECRET, { expiresIn: "24h" });

const auth = (tk?: string) => ({ Authorization: `Bearer ${tk ?? token()}` });

/** Linha esbelta como o SELECT da rota devolve (aliases em camelCase). */
function linha(p: Partial<Record<string, unknown>> = {}) {
  return {
    id: "p1",
    numeroSei: "26.17.000000001-1",
    tipo: "Tipo A",
    especificacao: "Especificacao",
    dataAutuacao: "10/12/2026",
    statusSistema: "em_andamento",
    createdAt: "2026-12-10T10:00:00.000Z",
    unidades: '[{"sigla":"DIPRO"}]',
    unidadeAtual: null,
    topoDataHora: "10/12/2026 09:00:00",
    campoUltimo: null,
    temResumo: 1,
    ...p,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.user.findUnique).mockResolvedValue(ADMIN as any);
  vi.mocked(prisma.userUnit.findMany).mockResolvedValue([] as any);
  vi.mocked(prisma.$queryRawUnsafe).mockResolvedValue([] as any);
  vi.mocked(prisma.$queryRaw).mockResolvedValue([] as any);
});

describe("GET /processos/resumo-geral (agregado da página inicial)", () => {
  it("KPIs, tops, recentes e evolução a partir das linhas esbeltas", async () => {
    vi.mocked(prisma.$queryRawUnsafe).mockResolvedValueOnce([
      // em andamento com histórico → parado, DIPRO, com resumo
      linha({ id: "a", numeroSei: "26.17.000000001-1", createdAt: "2026-12-10T10:00:00.000Z" }),
      // finalizado → NÃO conta em porUnidade; entra em evolucao.finais
      linha({
        id: "b",
        numeroSei: "26.17.000000002-2",
        statusSistema: "finalizado",
        dataAutuacao: "01/12/2026",
        topoDataHora: "05/12/2026 10:00:00",
        temResumo: 0,
        createdAt: "2026-12-09T10:00:00.000Z",
      }),
      // em_analise sem histórico → emAndamento (mapStatus), NÃO parado;
      // sem unidades → usa unidadeAtual no porUnidade
      linha({
        id: "c",
        numeroSei: "26.17.000000003-3",
        statusSistema: "em_analise",
        unidades: "[]",
        unidadeAtual: '{"sigla":"DIPAC"}',
        topoDataHora: null,
        temResumo: 0,
        createdAt: "2026-12-08T10:00:00.000Z",
      }),
      // filho anexado (excluído dos parados)
      linha({
        id: "d",
        numeroSei: "26.17.000000004-4",
        topoDataHora: "09/12/2026 08:00:00",
        temResumo: 0,
        createdAt: "2026-12-07T10:00:00.000Z",
      }),
      // em andamento SEM histórico → não é parado
      linha({
        id: "e",
        numeroSei: "26.17.000000005-5",
        topoDataHora: null,
        temResumo: 0,
        createdAt: "2026-12-06T10:00:00.000Z",
      }),
      // tipo sem informação → "Não informado"
      linha({
        id: "f",
        numeroSei: "26.17.000000006-6",
        tipo: null,
        topoDataHora: null,
        temResumo: 0,
        createdAt: "2026-12-05T10:00:00.000Z",
      }),
    ] as any).mockResolvedValueOnce([{ n: 1n }] as any); // Q2: parados (COUNT)

    const r = await request(app).get("/resumo-geral").set(auth());

    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({
      total: 6,
      emAndamento: 5, // tudo que não é finalizado (mapStatus do frontend)
      finalizados: 1,
      comResumo: 1,
      semResumo: 5,
      parados: 1, // COUNT da Q2 (em_andamento + histórico + não-filho)
    });
    // Q1 = linhas do período; Q2 = contagem de parados com exclusão de filhos
    const [sqlQ1] = (prisma.$queryRawUnsafe as any).mock.calls[0];
    const [sqlQ2] = (prisma.$queryRawUnsafe as any).mock.calls[1];
    expect(sqlQ1).toContain("FROM processes WHERE 1=1");
    expect(sqlQ2).toContain("NOT IN");
    expect(sqlQ2).toContain("json_each");
    expect(r.body.porUnidade).toEqual([
      { name: "DIPRO", value: 4 }, // a, d, e, f (b é finalizado; c cai no fallback)
      { name: "DIPAC", value: 1 },
    ]);
    expect(r.body.porTipo).toEqual([
      { name: "Tipo A", value: 5 },
      { name: "Não informado", value: 1 },
    ]);
    // recentes: top-5 por createdAt (desc) e SEM o campo ts
    expect(r.body.recentes.map((p: any) => p.id)).toEqual(["a", "b", "c", "d", "e"]);
    expect(r.body.recentes[0]).not.toHaveProperty("ts");
    expect(r.body.recentes[0].sigla).toBe("DIPRO");
    expect(r.body.recentes[2].sigla).toBe(null); // c: sem unidades → '—' no card
    // evolução: autuações por dia; finalização entra pela data do topo do histórico
    expect(r.body.evolucao.autuacoes).toEqual({ "2026-12-10": 5, "2026-12-01": 1 });
    expect(r.body.evolucao.finais).toEqual({ "2026-12-05": 1 });
  });

  it("período filtra por dataAutuacao; parados permanece global", async () => {
    vi.mocked(prisma.$queryRawUnsafe)
      .mockResolvedValueOnce([
        linha({ id: "in", dataAutuacao: "10/12/2026" }),
        linha({ id: "out", dataAutuacao: "01/11/2026", topoDataHora: "01/11/2026 10:00:00" }),
      ] as any)
      .mockResolvedValueOnce([{ n: 2n }] as any);

    const r = await request(app)
      .get("/resumo-geral?dateFrom=2026-12-01&dateTo=2026-12-31")
      .set(auth());

    expect(r.status).toBe(200);
    expect(r.body.total).toBe(1); // só a de dezembro
    expect(r.body.parados).toBe(2); // global: as duas são em_andamento com histórico
    expect(r.body.evolucao.autuacoes).toEqual({ "2026-12-10": 1 });
    // gate de período em SQL (espelho de dentroDoPeriodo) antes do json/TRIM
    const [sqlQ1] = (prisma.$queryRawUnsafe as any).mock.calls[0];
    expect(sqlQ1).toContain("substr(data_autuacao");
    expect(sqlQ1).toContain(">= '2026-12-01'");
    expect(sqlQ1).toContain("<= '2026-12-31'");
  });

  it("assistente: WHERE com LIKE por unidade e params corretos", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(ASSISTENTE as any);
    vi.mocked(prisma.userUnit.findMany).mockResolvedValue([
      { userId: "asu1", unitSigla: "DIPRO" },
      { userId: "asu1", unitSigla: "DIPAC" },
    ] as any);
    vi.mocked(prisma.$queryRawUnsafe)
      .mockResolvedValueOnce([linha()] as any)
      .mockResolvedValueOnce([{ n: 0n }] as any);

    const r = await request(app).get("/resumo-geral").set(auth(token("assistente", "asu1")));

    expect(r.status).toBe(200);
    expect(r.body.total).toBe(1);
    const [sqlQ1, ...paramsQ1] = (prisma.$queryRawUnsafe as any).mock.calls[0];
    expect(sqlQ1).toContain("unidades LIKE ?");
    expect(paramsQ1).toEqual(['%"sigla":"DIPRO"%', '%"sigla":"DIPAC"%']);
    // Q2 (parados) também respeita a ACL do assistente
    const [sqlQ2, ...paramsQ2] = (prisma.$queryRawUnsafe as any).mock.calls[1];
    expect(sqlQ2).toContain("p.unidades LIKE ?");
    expect(paramsQ2).toEqual(['%"sigla":"DIPRO"%', '%"sigla":"DIPAC"%']);
  });

  it("assistente sem unidades: resposta vazia sem consultar", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(ASSISTENTE as any);
    vi.mocked(prisma.userUnit.findMany).mockResolvedValue([] as any);

    const r = await request(app).get("/resumo-geral").set(auth(token("assistente", "asu1")));

    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ total: 0, emAndamento: 0, parados: 0, porUnidade: [] });
    expect(prisma.$queryRawUnsafe).not.toHaveBeenCalled();
  });

  it("falha na consulta vira 500 (não vira \"sem dados\")", async () => {
    vi.mocked(prisma.$queryRawUnsafe).mockRejectedValue(new Error("boom"));

    const r = await request(app).get("/resumo-geral").set(auth());

    expect(r.status).toBe(500);
    expect(r.body.error).toBeTruthy();
  });
});
