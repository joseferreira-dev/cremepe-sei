import { beforeEach, describe, expect, it, vi } from "vitest";
import jwt from "jsonwebtoken";
import { env } from "../src/config/env.js";

vi.mock("../src/db/prisma.js", () => ({
  prisma: { user: { findUnique: vi.fn() } },
}));

import { authMiddleware, adminOnly } from "../src/middleware/auth.js";
import { prisma } from "../src/db/prisma.js";

const findUnique = vi.mocked(prisma.user.findUnique as any);

function fakeRes() {
  const res: any = { statusCode: 200, body: undefined as unknown };
  res.status = (c: number) => {
    res.statusCode = c;
    return res;
  };
  res.json = (b: unknown) => {
    res.body = b;
    return res;
  };
  return res;
}

const assinar = (payload: object) => jwt.sign(payload, env.JWT_SECRET, { expiresIn: "24h" });

describe("authMiddleware", () => {
  beforeEach(() => vi.clearAllMocks());

  it("sem cabeçalho de autorização → 401", async () => {
    const req: any = { headers: {} };
    const res = fakeRes();
    const next = vi.fn();
    await authMiddleware(req, res, next);
    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });

  it("token inválido → 401 (sem consulta ao banco)", async () => {
    const req: any = { headers: { authorization: "Bearer xxx.yyy.zzz" } };
    const res = fakeRes();
    const next = vi.fn();
    await authMiddleware(req, res, next);
    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
    expect(findUnique).not.toHaveBeenCalled();
  });

  it("token válido mas usuário inexistente → 401 (revalidação no banco)", async () => {
    findUnique.mockResolvedValue(null);
    const token = assinar({ userId: "nao-existe", email: "x@y", role: "admin" });
    const req: any = { headers: { authorization: `Bearer ${token}` } };
    const res = fakeRes();
    const next = vi.fn();
    await authMiddleware(req, res, next);
    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });

  it("usuário desativado → 401 mesmo com token válido", async () => {
    findUnique.mockResolvedValue({ id: "u1", email: "a@b", role: "admin", active: false });
    const token = assinar({ userId: "u1", email: "a@b", role: "admin" });
    const req: any = { headers: { authorization: `Bearer ${token}` } };
    const res = fakeRes();
    const next = vi.fn();
    await authMiddleware(req, res, next);
    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });

  it("papel vem do BANCO, nunca do token (token forjado como admin)", async () => {
    findUnique.mockResolvedValue({ id: "u1", email: "a@b", role: "analista", active: true });
    const token = assinar({ userId: "u1", email: "a@b", role: "admin" });
    const req: any = { headers: { authorization: `Bearer ${token}` } };
    const res = fakeRes();
    const next = vi.fn();
    await authMiddleware(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBe(200);
    expect(req.user).toEqual({ userId: "u1", email: "a@b", role: "analista" });
  });

  it("erro de banco é repassado ao next(err)", async () => {
    findUnique.mockRejectedValue(new Error("db down"));
    const token = assinar({ userId: "u1", email: "a@b", role: "admin" });
    const req: any = { headers: { authorization: `Bearer ${token}` } };
    const res = fakeRes();
    const next = vi.fn();
    await authMiddleware(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0][0]).toBeInstanceOf(Error);
    expect(res.statusCode).toBe(200); // nenhum status enviado
  });
});

describe("adminOnly", () => {
  it("não-admin → 403; admin → next", () => {
    const res = fakeRes();
    const next = vi.fn();
    adminOnly({ user: { userId: "u1", email: "a@b", role: "assistente" } } as any, res, next);
    expect(res.statusCode).toBe(403);
    expect(next).not.toHaveBeenCalled();

    const res2 = fakeRes();
    const next2 = vi.fn();
    adminOnly({ user: { userId: "u2", email: "c@d", role: "admin" } } as any, res2, next2);
    expect(next2).toHaveBeenCalledTimes(1);
    expect(res2.statusCode).toBe(200);
  });
});
