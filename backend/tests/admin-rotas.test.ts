import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import jwt from "jsonwebtoken";
import { env } from "../src/config/env.js";

vi.mock("../src/db/prisma.js", () => {
  const prisma: any = {
    user: { findUnique: vi.fn(), update: vi.fn(), create: vi.fn() },
    userUnit: { findMany: vi.fn(), count: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn() },
    auditLog: { create: vi.fn() },
    $transaction: vi.fn(async (ops: any[]) => {
      for (const op of ops) await op;
      return [];
    }),
  };
  return { prisma };
});

vi.mock("../src/services/sei.js", () => ({
  buscarUnidadesDoUsuario: vi.fn(),
  listarUnidades: vi.fn(),
  testarConexao: vi.fn(),
}));

import adminRouter from "../src/routes/admin.js";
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

const ALVO = {
  id: "alu1",
  email: "alvo@cremepe.org.br",
  role: "assistente",
  active: true,
  username: "alvo",
  name: "Alvo",
  authSource: "local",
  createdAt: "2026-01-01T00:00:00Z",
};

const app = express();
app.use(express.json());
app.use("/api/administracao", adminRouter);

const auth = () => ({
  Authorization: `Bearer ${jwt.sign({ userId: "admin1", email: "a@a", role: "admin" }, env.JWT_SECRET, { expiresIn: "24h" })}`,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.user.findUnique).mockResolvedValue(ADMIN as any);
  vi.mocked(prisma.auditLog.create).mockResolvedValue({} as any);
  vi.mocked(prisma.user.update).mockResolvedValue({} as any);
  vi.mocked(prisma.userUnit.count).mockResolvedValue(0 as any);
});

describe("Gestão de usuários — validações (M5/L8)", () => {
  it("POST com papel inválido → 400 (whitelist fail-closed)", async () => {
    vi.mocked(prisma.user.findUnique).mockImplementation((async (args: any) => {
      if (args.where.username || args.where.email) return null; // nada em uso
      return ADMIN;
    }) as any);

    const r = await request(app)
      .post("/api/administracao/usuarios")
      .set(auth())
      .send({ name: "Novo", email: "novo@cremepe.org.br", role: "hacker", password: "senha12345" });

    expect(r.status).toBe(400);
    expect(String(r.body.error)).toContain("Papel inválido");
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it("PUT com papel inválido → 400", async () => {
    vi.mocked(prisma.user.findUnique).mockImplementation((async (args: any) =>
      args.where.id === "alu1" ? ALVO : ADMIN) as any);

    const r = await request(app)
      .put("/api/administracao/usuarios/alu1")
      .set(auth())
      .send({ role: "superuser" });

    expect(r.status).toBe(400);
    expect(String(r.body.error)).toContain("Papel inválido");
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("PUT com e-mail já cadastrado → 409 (pré-checagem, antes do update)", async () => {
    vi.mocked(prisma.user.findUnique).mockImplementation((async (args: any) => {
      if (args.where.email) return { ...ALVO, id: "outro" }; // e-mail em uso
      if (args.where.id === "alu1") return ALVO;
      return ADMIN;
    }) as any);

    const r = await request(app)
      .put("/api/administracao/usuarios/alu1")
      .set(auth())
      .send({ email: "em-uso@cremepe.org.br" });

    expect(r.status).toBe(409);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it("POST com corrida de e-mail/username (P2002) → 409, não 500 (L8)", async () => {
    vi.mocked(prisma.user.findUnique).mockImplementation((async (args: any) => {
      if (args.where.username || args.where.email) return null;
      return ADMIN;
    }) as any);
    vi.mocked(prisma.user.create).mockRejectedValue(Object.assign(new Error("unique"), { code: "P2002" }));

    const r = await request(app)
      .post("/api/administracao/usuarios")
      .set(auth())
      .send({ name: "Novo", email: "corrida@cremepe.org.br", role: "assistente", password: "senha12345" });

    expect(r.status).toBe(409);
    expect(String(r.body.error)).toContain("já cadastrado");
  });
});
