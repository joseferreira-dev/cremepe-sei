import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import request from "supertest";
import bcrypt from "bcryptjs";

vi.mock("../src/db/prisma.js", () => {
  const prisma: any = {
    user: { findUnique: vi.fn(), update: vi.fn(), create: vi.fn() },
    userUnit: { findMany: vi.fn(), create: vi.fn() },
    auditLog: { create: vi.fn() },
  };
  return { prisma };
});

vi.mock("../src/services/ldap.js", () => ({
  ldapBind: vi.fn(),
  escaparFiltroLdap: (v: string) => v,
}));

vi.mock("../src/services/sei.js", () => ({
  buscarUnidadesDoUsuario: vi.fn(),
  listarUnidades: vi.fn(),
}));

import authRouter from "../src/routes/auth.js";
import { prisma } from "../src/db/prisma.js";
import { ldapBind } from "../src/services/ldap.js";
import { buscarUnidadesDoUsuario } from "../src/services/sei.js";

const app = express();
app.use(express.json());
app.use("/api/autenticacao", authRouter);

const CONTA_AD_EXISTENTE = {
  id: "u-ad",
  name: "Ana AD",
  email: "ana@cremepe.org.br",
  role: "assistente",
  authSource: "ad",
  username: "ana.ad",
  active: true,
  createdAt: "2026-01-01T00:00:00Z",
  passwordHash: "",
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.auditLog.create).mockResolvedValue({} as any);
  vi.mocked(prisma.user.update).mockResolvedValue({} as any);
  vi.mocked(prisma.userUnit.create).mockResolvedValue({} as any);
  vi.mocked(buscarUnidadesDoUsuario).mockResolvedValue([] as any);
});

describe("POST /autenticacao/login", () => {
  it("primeiro acesso AD com corrida (P2002) → reutiliza a conta criada, não 500 (L10)", async () => {
    vi.mocked(prisma.user.findUnique)
      .mockResolvedValueOnce(null) // username ainda não existe
      .mockResolvedValueOnce(null) // e-mail em uso? não
      .mockResolvedValueOnce(CONTA_AD_EXISTENTE); // recuperação pós-P2002
    vi.mocked(ldapBind).mockResolvedValue({
      sAMAccountName: "novo.ad",
      displayName: "Novo AD",
      mail: "novo@cremepe.org.br",
      userPrincipalName: "novo.ad@cremepe.org.br",
    } as any);
    vi.mocked(prisma.user.create).mockRejectedValue(Object.assign(new Error("unique"), { code: "P2002" }));

    const r = await request(app)
      .post("/api/autenticacao/login")
      .send({ email: "novo.ad", password: "senha-do-ad" });

    expect(r.status).toBe(200);
    expect(r.body.token).toBeTruthy();
    expect(r.body.user).toMatchObject({
      id: CONTA_AD_EXISTENTE.id,
      username: "ana.ad",
      active: true,
      createdAt: CONTA_AD_EXISTENTE.createdAt,
    });
  });

  it("login local devolve o usuário COMPLETO (active/createdAt/username — L6)", async () => {
    const hash = await bcrypt.hash("senha-segura", 4);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "u-local",
      name: "Local",
      email: "local@cremepe.org.br",
      role: "analista",
      authSource: "local",
      username: "local",
      active: true,
      createdAt: "2026-02-03T04:05:06.000Z",
      passwordHash: hash,
    } as any);

    const r = await request(app)
      .post("/api/autenticacao/login")
      .send({ email: "local", password: "senha-segura" });

    expect(r.status).toBe(200);
    expect(r.body.user).toMatchObject({
      id: "u-local",
      role: "analista",
      authSource: "local",
      username: "local",
      active: true,
      createdAt: "2026-02-03T04:05:06.000Z",
    });
  });

  it("conta desativada → 403", async () => {
    const hash = await bcrypt.hash("senha-segura", 4);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "u-off",
      name: "Off",
      email: "off@cremepe.org.br",
      role: "assistente",
      authSource: "local",
      username: "off",
      active: false,
      createdAt: "2026-01-01T00:00:00Z",
      passwordHash: hash,
    } as any);

    const r = await request(app)
      .post("/api/autenticacao/login")
      .send({ email: "off", password: "senha-segura" });

    expect(r.status).toBe(403);
  });
});
