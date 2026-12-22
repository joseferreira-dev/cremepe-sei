import { existsSync } from "fs";
import { fileURLToPath } from "url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import express from "express";
import request from "supertest";
import jwt from "jsonwebtoken";
import { env } from "../src/config/env.js";
import { prisma } from "../src/db/prisma.js";
import processesRouter from "../src/routes/processes.js";

/**
 * Integracao com o banco REAL: reproduz a regresao do `id in` grande
 * (Prisma 6.19.3 devolvia mais linhas que o `take` — take 10 → 30 — e por
 * isso a sincronizacao em lote coletava 1011 de 2009 processos). Pula quando
 * nao ha `backend/prisma/dev.db` (caminho relativo a ESTE arquivo; o cwd do
 * vitest nao e confiavel).
 */
const temBanco = existsSync(fileURLToPath(new URL("../prisma/dev.db", import.meta.url)));

describe.skipIf(!temBanco)("listagem com filtro de periodo (integracao Prisma real)", () => {
  let token = "";
  const app = express();
  app.use(express.json());
  app.use("/", processesRouter);

  beforeAll(async () => {
    const admin = await prisma.user.findFirst({ where: { role: "admin" } });
    if (admin) {
      token = jwt.sign({ userId: admin.id, email: admin.email, role: "admin" }, env.JWT_SECRET, { expiresIn: "24h" });
    }
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  const get = (qs: string) =>
    request(app).get("/" + qs).set("Authorization", `Bearer ${token}`);

  it("dateTo + limit: cada pagina respeita o limite e as paginas nao se sobrepoe", async () => {
    const p1 = await get("?status=all&dateTo=2026-02-28&limit=10&page=1");
    expect(p1.status).toBe(200);
    // regressao: com o `id in` de ~2000 ids, o take=10 devolvia 30
    expect(p1.body.processes.length).toBeLessThanOrEqual(10);

    const p2 = await get("?status=all&dateTo=2026-02-28&limit=10&page=2");
    expect(p2.body.processes.length).toBeLessThanOrEqual(10);

    const ids1 = new Set<string>(p1.body.processes.map((p: any) => p.id));
    expect(p2.body.processes.some((p: any) => ids1.has(p.id))).toBe(false);

    // ultima pagina tambem respeita o limite e nao repete a primeira
    const total: number = p1.body.pagination.total;
    const ultima = Math.max(1, Math.ceil(total / 10));
    if (ultima > 1) {
      const pLast = await get(`?status=all&dateTo=2026-02-28&limit=10&page=${ultima}`);
      expect(pLast.body.processes.length).toBeLessThanOrEqual(10);
      expect(pLast.body.processes.some((p: any) => ids1.has(p.id))).toBe(false);
    }
  }, 60000);

  it("filtro de periodo combinado com resumo desatualizado respeita os dois", async () => {
    const r = await get("?dateTo=2026-02-28&resumo=desatualizado&limit=10&page=1");
    expect(r.status).toBe(200);
    expect(r.body.processes.length).toBeLessThanOrEqual(10);
  }, 60000);

  it("invariante do filtro desatualizado: andamentos[0] é o mais recente", async () => {
    // O SQL de resumo=desatualizado usa o TOPO do histórico em vez de
    // MAX(json_each) (2,7x mais rápido com resultado identico). Se algum
    // caminho de escrita gravar o histórico fora de ordem, este teste falha
    // antes de o filtro passar a errar silenciosamente.
    const linhas = await prisma.$queryRaw<Array<{ n: bigint }>>`
      SELECT COUNT(*) AS n FROM processes p
      WHERE json_valid(p.andamentos)
        AND json_array_length(p.andamentos) > 0
        AND (SELECT MAX(
                substr(json_extract(j.value, '$.dataHora'), 7, 4) || '-' ||
                substr(json_extract(j.value, '$.dataHora'), 4, 2) || '-' ||
                substr(json_extract(j.value, '$.dataHora'), 1, 2) || ' ' ||
                substr(json_extract(j.value, '$.dataHora'), 12, 8)
              )
              FROM json_each(p.andamentos) AS j
              WHERE length(json_extract(j.value, '$.dataHora')) = 19
            ) IS NOT (SELECT CASE WHEN length(json_extract(p.andamentos, '$[0].dataHora')) = 19
                    THEN substr(json_extract(p.andamentos, '$[0].dataHora'), 7, 4) || '-' ||
                         substr(json_extract(p.andamentos, '$[0].dataHora'), 4, 2) || '-' ||
                         substr(json_extract(p.andamentos, '$[0].dataHora'), 1, 2) || ' ' ||
                         substr(json_extract(p.andamentos, '$[0].dataHora'), 12, 8)
                  END)
        -- IS NOT (null-safe): topo sem dataHora válida com outro andamento
        -- válido seria divergência e não pode escapar por "<>" (NULL)
    `;
    expect(Number(linhas[0]?.n ?? -1)).toBe(0);
  }, 120000);
});
