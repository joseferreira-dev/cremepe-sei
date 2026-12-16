import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/db/prisma.js", () => ({
  prisma: { process: { count: vi.fn(), findMany: vi.fn() } },
}));

// O cache da base é estado do módulo: cada teste carrega o módulo FRESKO
// (resetModules) para não herdar cache/contagem dos anteriores.
beforeEach(() => vi.resetModules());

async function carregar() {
  const enc = await import("../src/services/encaminhamento.js");
  const { prisma } = await import("../src/db/prisma.js");
  vi.mocked(prisma.process.count as any).mockResolvedValue(10);
  vi.mocked(prisma.process.findMany as any).mockResolvedValue([]);
  return {
    carregarBase: enc.carregarBase,
    count: prisma.process.count as any,
    findMany: prisma.process.findMany as any,
  };
}

describe("carregarBase — dedup da reconstrução em frio (L5)", () => {
  it("requisições concorrentes compartilham UMA reconstrução", async () => {
    const { carregarBase, findMany } = await carregar();
    const [a, b, c] = await Promise.all([carregarBase(), carregarBase(), carregarBase()]);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
    expect(b).toBe(c);
  });

  it("base já quente não reconstrói (cache por contagem + TTL)", async () => {
    const { carregarBase, findMany } = await carregar();
    await carregarBase();
    await carregarBase();
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it("contagem mudou → reconstrói", async () => {
    const { carregarBase, findMany, count } = await carregar();
    await carregarBase();
    count.mockResolvedValue(11);
    await carregarBase();
    expect(findMany).toHaveBeenCalledTimes(2);
  });

  it("rejeição na reconstrução libera a fila (próxima chamada tenta de novo)", async () => {
    const { carregarBase, findMany } = await carregar();
    findMany.mockRejectedValueOnce(new Error("db off"));
    await expect(carregarBase()).rejects.toThrow("db off");
    await carregarBase(); // sem cache — nova tentativa
    expect(findMany).toHaveBeenCalledTimes(2);
  });
});
