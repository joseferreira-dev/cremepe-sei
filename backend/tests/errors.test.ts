import { describe, expect, it, vi, afterEach } from "vitest";
import { AppError, errorHandler } from "../src/utils/errors.js";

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

const noop = () => {};

afterEach(() => vi.restoreAllMocks());

describe("errorHandler (L2: uploads)", () => {
  it("Multer LIMIT_FILE_SIZE → 413 com mensagem de limite", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const err = Object.assign(new Error("File too large"), {
      name: "MulterError",
      code: "LIMIT_FILE_SIZE",
    });
    const res = fakeRes();
    errorHandler(err, {} as any, res, noop as any);
    expect(res.statusCode).toBe(413);
    expect(res.body).toEqual({ error: "Arquivo excede o limite de 50 MB." });
  });

  it("Multer com outro código → 400", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const err = Object.assign(new Error("Unexpected field"), {
      name: "MulterError",
      code: "LIMIT_UNEXPECTED_FILE",
    });
    const res = fakeRes();
    errorHandler(err, {} as any, res, noop as any);
    expect(res.statusCode).toBe(400);
    expect(String((res.body as any).error)).toContain("Upload inválido");
  });

  it("fileFilter rejeitando o tipo → 400 com a mensagem", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = fakeRes();
    errorHandler(new Error("Tipo de arquivo não suportado: .exe"), {} as any, res, noop as any);
    expect(res.statusCode).toBe(400);
    expect(res.body).toEqual({ error: "Tipo de arquivo não suportado: .exe" });
  });

  it("AppError preserva status e mensagem", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = fakeRes();
    errorHandler(new AppError(418, "mensagem do domínio"), {} as any, res, noop as any);
    expect(res.statusCode).toBe(418);
    expect(res.body).toEqual({ error: "mensagem do domínio" });
  });

  it("erro desconhecido → 500 genérico, sem vazar a mensagem interna (L3)", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = fakeRes();
    errorHandler(new Error("stack trace interno sensível"), {} as any, res, noop as any);
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ error: "Erro interno do servidor." });
  });
});
