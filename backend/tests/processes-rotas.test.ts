import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import jwt from "jsonwebtoken";
import { env } from "../src/config/env.js";

vi.mock("../src/db/prisma.js", () => {
  const prisma: any = {
    user: { findUnique: vi.fn(), findMany: vi.fn() },
    userUnit: { findMany: vi.fn() },
    process: { findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    annotation: { findUnique: vi.fn(), update: vi.fn(), delete: vi.fn() },
    syncLog: { create: vi.fn() },
    tag: { count: vi.fn() },
    processTag: { deleteMany: vi.fn(), createMany: vi.fn() },
    auditLog: { create: vi.fn() },
    $transaction: vi.fn(async (ops: any[]) => {
      for (const op of ops) await op;
      return [];
    }),
  };
  return { prisma };
});

vi.mock("../src/services/sei.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/services/sei.js")>();
  return {
    ...original, // isProcessoConcluido / montarUnidadesParaBusca continuam reais
    consultarProcedimento: vi.fn(),
    listarAndamentos: vi.fn(),
    listarUnidades: vi.fn(),
  };
});

import processesRouter from "../src/routes/processes.js";
import { prisma } from "../src/db/prisma.js";
import { consultarProcedimento, listarAndamentos, listarUnidades } from "../src/services/sei.js";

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

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.user.findUnique).mockResolvedValue(ADMIN as any);
  vi.mocked(prisma.userUnit.findMany).mockResolvedValue([] as any);
  vi.mocked(prisma.process.findMany).mockResolvedValue([] as any);
  vi.mocked(prisma.auditLog.create).mockResolvedValue({} as any);
  vi.mocked(prisma.syncLog.create).mockResolvedValue({} as any);
  vi.mocked(prisma.process.update).mockResolvedValue({} as any);
  vi.mocked(listarUnidades).mockResolvedValue([] as any);
  vi.mocked(listarAndamentos).mockResolvedValue({ andamentos: [], completo: true } as any);
});

describe("POST /processos", () => {
  it("numeroSei fora do formato → 400 antes de qualquer consulta ao SEI", async () => {
    const r = await request(app).post("/").set(auth()).send({ numeroSei: "<script>x</script>" });
    expect(r.status).toBe(400);
    expect(consultarProcedimento).not.toHaveBeenCalled();
    expect(prisma.process.findUnique).not.toHaveBeenCalled();
  });

  it("201 devolve o processo com JSONs parseados e tags (L6: forma honesta)", async () => {
    const registro = {
      id: "p1",
      numeroSei: "26.17.000006335-4",
      tipo: "Institucional",
      especificacao: "Esp",
      dataAutuacao: "01/01/2026",
      nivelAcesso: "Público",
      linkSei: "http://sei",
      assuntos: '["Assunto 1"]',
      interessados: '["Interessado"]',
      unidadeAtual: null,
      unidades: '[{"id":"1","sigla":"CREMEPE/A","descricao":"A"}]',
      andamentos: '[{"id":"a1","descricao":"d","dataHora":"01/01/2026 10:00:00","usuario":"u","unidade":"CREMEPE/A"}]',
      procedimentosRelacionados: "[]",
      procedimentosAnexados: "[]",
      ultimoAndamento:
        '{"descricao":"Conclusão do processo na unidade","dataHora":"01/01/2026 10:00:00","usuario":"u","unidade":"CREMEPE/A"}',
      resumoIa: null,
      statusSistema: "finalizado",
      sincronizadoEm: "2026-01-01T00:00:00Z",
      createdAt: "2026-01-01T00:00:00Z",
      buscaNormalizada: "",
    };

    vi.mocked(prisma.process.findUnique).mockImplementation(((args: any) =>
      args.where.numeroSei
        ? Promise.resolve(null)
        : Promise.resolve({ ...registro, tags: [] })) as any);
    vi.mocked(prisma.process.create).mockResolvedValue(registro as any);
    vi.mocked(consultarProcedimento).mockResolvedValue({
      TipoProcedimento: { Nome: "Institucional: Teste" },
      Especificacao: "Esp SEI",
      Assuntos: [{ Descricao: "Assunto 1" }],
      Interessados: [{ Nome: "Interessado" }],
      NivelAcesso: "Público",
      LinkAcesso: "http://sei",
      DataAutuacao: "01/01/2026",
      UnidadeAtual: null,
      UnidadesProcedimentoAberto: [{ Unidade: { IdUnidade: "1", Sigla: "CREMEPE/A", Descricao: "A" } }],
      ProcedimentosRelacionados: [],
      ProcedimentosAnexados: [],
      UltimoAndamento: {
        Descricao: "Conclusão do processo na unidade",
        DataHora: "01/01/2026 10:00:00",
        Usuario: { Nome: "u" },
        Unidade: { Sigla: "CREMEPE/A" },
      },
    } as any);

    const r = await request(app).post("/").set(auth()).send({ numeroSei: "26.17.000006335-4" });

    expect(r.status).toBe(201);
    expect(r.body.numeroSei).toBe("26.17.000006335-4");
    expect(Array.isArray(r.body.assuntos)).toBe(true);
    expect(Array.isArray(r.body.interessados)).toBe(true);
    expect(Array.isArray(r.body.andamentos)).toBe(true);
    expect(Array.isArray(r.body.tags)).toBe(true);
    expect(typeof r.body.ultimoAndamento).toBe("object");
    expect(Array.isArray(r.body.procedimentosAnexados)).toBe(true);
  });
});

describe("ACL das anotações (L4: o :id do processo vale)", () => {
  const procAcessivel = {
    id: "proc1",
    numeroSei: "26.17.000000001-1",
    nivelAcesso: null,
    unidades: '[{"id":"1","sigla":"CREMEPE/X","descricao":"X"}]',
    unidadeAtual: null,
  };

  beforeEach(() => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(ASSISTENTE as any);
    vi.mocked(prisma.userUnit.findMany).mockResolvedValue([
      { unitSigla: "CREMEPE/X" },
    ] as any);
  });

  it("PUT sem acesso ao processo → 403 (nem carrega a anotação)", async () => {
    vi.mocked(prisma.process.findUnique).mockResolvedValue({
      ...procAcessivel,
      unidades: "[]",
    } as any);

    const r = await request(app)
      .put("/proc1/anotacoes/ann1")
      .set(auth(token("assistente", "asu1")))
      .send({ content: "texto" });

    expect(r.status).toBe(403);
    expect(prisma.annotation.findUnique).not.toHaveBeenCalled();
    expect(prisma.annotation.update).not.toHaveBeenCalled();
  });

  it("PUT com anotação de OUTRO processo no caminho → 404", async () => {
    vi.mocked(prisma.process.findUnique).mockResolvedValue(procAcessivel as any);
    vi.mocked(prisma.annotation.findUnique).mockResolvedValue({
      id: "ann1",
      processId: "OUTRO-PROCESSO",
      userId: "asu1",
    } as any);

    const r = await request(app)
      .put("/proc1/anotacoes/ann1")
      .set(auth(token("assistente", "asu1")))
      .send({ content: "texto" });

    expect(r.status).toBe(404);
    expect(prisma.annotation.update).not.toHaveBeenCalled();
  });

  it("PUT anotação de terceiro → 403 (só o autor edita)", async () => {
    vi.mocked(prisma.process.findUnique).mockResolvedValue(procAcessivel as any);
    vi.mocked(prisma.annotation.findUnique).mockResolvedValue({
      id: "ann1",
      processId: "proc1",
      userId: "outro-usuario",
    } as any);

    const r = await request(app)
      .put("/proc1/anotacoes/ann1")
      .set(auth(token("assistente", "asu1")))
      .send({ content: "texto" });

    expect(r.status).toBe(403);
    expect(prisma.annotation.update).not.toHaveBeenCalled();
  });

  it("PUT autor + processo certo → 200", async () => {
    vi.mocked(prisma.process.findUnique).mockResolvedValue(procAcessivel as any);
    vi.mocked(prisma.annotation.findUnique).mockResolvedValue({
      id: "ann1",
      processId: "proc1",
      userId: "asu1",
    } as any);
    vi.mocked(prisma.annotation.update).mockResolvedValue({ id: "ann1", content: "texto" } as any);

    const r = await request(app)
      .put("/proc1/anotacoes/ann1")
      .set(auth(token("assistente", "asu1")))
      .send({ content: "texto" });

    expect(r.status).toBe(200);
    expect(prisma.annotation.update).toHaveBeenCalledTimes(1);
  });

  it("DELETE sem acesso ao processo → 403", async () => {
    vi.mocked(prisma.process.findUnique).mockResolvedValue({
      ...procAcessivel,
      unidades: "[]",
    } as any);

    const r = await request(app)
      .delete("/proc1/anotacoes/ann1")
      .set(auth(token("assistente", "asu1")));

    expect(r.status).toBe(403);
    expect(prisma.annotation.delete).not.toHaveBeenCalled();
  });

  it("DELETE autor + processo certo → 200", async () => {
    vi.mocked(prisma.process.findUnique).mockResolvedValue(procAcessivel as any);
    vi.mocked(prisma.annotation.findUnique).mockResolvedValue({
      id: "ann1",
      processId: "proc1",
      userId: "asu1",
    } as any);
    vi.mocked(prisma.annotation.delete).mockResolvedValue({} as any);

    const r = await request(app)
      .delete("/proc1/anotacoes/ann1")
      .set(auth(token("assistente", "asu1")));

    expect(r.status).toBe(200);
    expect(prisma.annotation.delete).toHaveBeenCalledTimes(1);
  });
});

describe("GET /processos/:id/pais (L9: assistente só vê pais acessíveis)", () => {
  const filho = {
    id: "filho1",
    numeroSei: "26.17.000000002-2",
    nivelAcesso: null,
    unidades: '[{"id":"1","sigla":"CREMEPE/X","descricao":"X"}]',
    unidadeAtual: null,
  };

  const paiFora = {
    id: "pai1",
    numeroSei: "26.17.000000001-1",
    tipo: "Institucional",
    statusSistema: "em_andamento",
    procedimentosAnexados: '[{"numero":"26.17.000000002-2"}]',
    nivelAcesso: "Restrito",
    unidades: '[{"id":"9","sigla":"CREMEPE/OUTRA","descricao":"O"}]',
    unidadeAtual: null,
  };

  const paiDentro = {
    id: "pai2",
    numeroSei: "26.17.000000003-3",
    tipo: "Institucional",
    statusSistema: "finalizado",
    procedimentosAnexados: '[{"numero":"26.17.000000002-2"}]',
    nivelAcesso: null,
    unidades: '[{"id":"1","sigla":"CREMEPE/X","descricao":"X"}]',
    unidadeAtual: null,
  };

  it("assistente vê apenas os pais das SUAS unidades", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(ASSISTENTE as any);
    vi.mocked(prisma.userUnit.findMany).mockResolvedValue([{ unitSigla: "CREMEPE/X" }] as any);
    vi.mocked(prisma.process.findUnique).mockResolvedValue(filho as any);
    vi.mocked(prisma.process.findMany).mockResolvedValue([paiFora, paiDentro] as any);

    const r = await request(app).get("/filho1/pais").set(auth(token("assistente", "asu1")));

    expect(r.status).toBe(200);
    expect(r.body.pais.map((p: any) => p.numero)).toEqual(["26.17.000000003-3"]);
  });

  it("admin vê todos os pais", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue(ADMIN as any);
    vi.mocked(prisma.process.findUnique).mockResolvedValue(filho as any);
    vi.mocked(prisma.process.findMany).mockResolvedValue([paiFora, paiDentro] as any);

    const r = await request(app).get("/filho1/pais").set(auth());

    expect(r.status).toBe(200);
    expect(r.body.pais).toHaveLength(2);
  });
});
