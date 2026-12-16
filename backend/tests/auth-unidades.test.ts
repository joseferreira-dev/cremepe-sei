import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import jwt from "jsonwebtoken";
import { env } from "../src/config/env.js";

vi.mock("../src/db/prisma.js", () => {
  const prisma: any = {
    user: { findUnique: vi.fn(), update: vi.fn() },
    userUnit: { count: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn() },
    auditLog: { create: vi.fn() },
    $transaction: vi.fn(async (ops: any[]) => {
      for (const op of ops) await op;
      return [];
    }),
  };
  return { prisma };
});

vi.mock("../src/services/sei.js", () => ({
  listarUnidades: vi.fn(),
  buscarUnidadesDoUsuario: vi.fn(),
}));

import authRoutes from "../src/routes/auth.js";
import { prisma } from "../src/db/prisma.js";
import { buscarUnidadesDoUsuario, listarUnidades } from "../src/services/sei.js";

const usuario = {
  id: "u1",
  name: "Fulano",
  email: "fulano@cremepe.org.br",
  role: "analista",
  authSource: "ad",
  username: "fulano.silva",
  active: true,
};

const app = express();
app.use(express.json());
app.use("/api/autenticacao", authRoutes);

const token = () =>
  jwt.sign({ userId: usuario.id, email: usuario.email, role: usuario.role }, env.JWT_SECRET, { expiresIn: "24h" });

const sincronizar = () =>
  request(app)
    .post("/api/autenticacao/sincronizar-unidades")
    .set("Authorization", `Bearer ${token()}`);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.user.findUnique).mockResolvedValue(usuario as any);
  vi.mocked(prisma.userUnit.count).mockResolvedValue(3 as any);
  vi.mocked(prisma.userUnit.deleteMany).mockResolvedValue({ count: 0 } as any);
  vi.mocked(prisma.userUnit.createMany).mockResolvedValue({ count: 0 } as any);
  vi.mocked(prisma.user.update).mockResolvedValue({} as any);
  vi.mocked(prisma.auditLog.create).mockResolvedValue({} as any);
});

describe("POST /autenticacao/sincronizar-unidades (H3)", () => {
  it("falha no SEI → 500 e as unidades do usuário NÃO são apagadas (sem lockout)", async () => {
    vi.mocked(buscarUnidadesDoUsuario).mockRejectedValue(new Error("SEI timeout"));

    const r = await sincronizar();

    expect(r.status).toBe(500);
    expect(prisma.userUnit.deleteMany).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("SEI sem unidades → mantém as atuais (atribuições manuais não são destruídas)", async () => {
    vi.mocked(buscarUnidadesDoUsuario).mockResolvedValue([]);

    const r = await sincronizar();

    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ synced: 0, mantidas: 3 });
    expect(prisma.userUnit.deleteMany).not.toHaveBeenCalled();
    expect(prisma.userUnit.createMany).not.toHaveBeenCalled();
    expect(prisma.userUnit.count).toHaveBeenCalledWith({ where: { userId: usuario.id } });
  });

  it("SEI com unidades → troca atômica (deleteMany + createMany na transação)", async () => {
    vi.mocked(buscarUnidadesDoUsuario).mockResolvedValue([
      { IdUnidade: "1", Sigla: "CREMEPE/A", Descricao: "A" },
      { IdUnidade: "2", Sigla: "CREMEPE/B", Descricao: "B" },
    ]);

    const r = await sincronizar();

    expect(r.status).toBe(200);
    expect(r.body).toEqual({ synced: 2 });
    expect(buscarUnidadesDoUsuario).toHaveBeenCalledWith("fulano.silva");
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.userUnit.deleteMany).toHaveBeenCalledTimes(1);
    expect(prisma.userUnit.createMany).toHaveBeenCalledTimes(1);
    expect(prisma.userUnit.createMany.mock.calls[0][0].data).toHaveLength(2);
    expect(prisma.user.update).toHaveBeenCalledTimes(1);
  });

  it("admin sincroniza via listarUnidades (sem busca por sigla)", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ ...usuario, role: "admin" } as any);
    vi.mocked(listarUnidades).mockResolvedValue([
      { IdUnidade: "9", Sigla: "CREMEPE/Z", Descricao: "Z" },
    ] as any);

    const r = await sincronizar();

    expect(r.status).toBe(200);
    expect(r.body).toEqual({ synced: 1 });
    expect(buscarUnidadesDoUsuario).not.toHaveBeenCalled();
    expect(listarUnidades).toHaveBeenCalledTimes(1);
  });
});
