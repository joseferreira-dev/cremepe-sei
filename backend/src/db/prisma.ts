import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as { prisma: PrismaClient };

export const prisma = globalForPrisma.prisma || new PrismaClient();

// WAL (propriedade persistente do arquivo): leituras nunca bloqueiam a
// escrita e a escrita fica ~2x mais rápida. Sem isso, a sincronização em
// lote disputa o banco com as listagens e o engine do Prisma pode entrar em
// deadlock interno de lock (P1008 "Socket timeout" — prisma#29870, já
// observado em lote real). Idempotente — roda também em bancos novos (o
// dev.db é gitignored e um clone nasceria em journal_mode=delete).
if (!globalForPrisma.prisma) {
  prisma
    .$queryRawUnsafe("PRAGMA journal_mode=WAL")
    .then((r) => console.log("[DB] journal_mode:", JSON.stringify(r)))
    .catch((e) => console.warn("[DB] Não foi possível ativar WAL:", e.message));
}

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
