import "../src/config/env.js";
import { prisma } from "../src/db/prisma.js";
import { unidadesDeHistorico, unidadesGravadas } from "../src/routes/processes.js";

/**
 * Repara `processes.unidades` de processos FINALIZADOS cujo conjunto gravado
 * difere do histórico de andamentos (casos gravados com as unidades abertas do
 * SEI em vez do histórico — ex.: herança com filho ainda aberto, que deixava a
 * coluna UNIDADES da listagem com menos unidades do que o processo percorreu).
 * Mantém tudo que já existe e acrescenta as faltantes (união).
 */
async function main() {
  const finalizados = await prisma.process.findMany({
    where: { statusSistema: "finalizado" },
    select: { id: true, numeroSei: true, unidades: true, andamentos: true },
  });

  let atualizados = 0;
  let iguais = 0;
  const exemplos: string[] = [];

  for (const p of finalizados) {
    let stored: { id: string; sigla: string; descricao: string }[] = [];
    try { stored = JSON.parse(p.unidades || "[]"); } catch { /* vazio */ }
    const historico = unidadesDeHistorico(JSON.parse(p.andamentos || "[]"));
    if (historico.length === 0) continue;

    const novo = unidadesGravadas("finalizado", stored, historico);
    const mesmo = JSON.stringify(novo) === JSON.stringify(stored);
    if (mesmo) { iguais++; continue; }

    await prisma.process.update({ where: { id: p.id }, data: { unidades: JSON.stringify(novo) } });
    atualizados++;
    if (exemplos.length < 5) {
      exemplos.push(`${p.numeroSei} | ${stored.map((u) => u.sigla).join(",") || "(vazio)"} -> ${novo.map((u) => u.sigla).join(",")}`);
    }
  }

  console.log(`finalizados analisados: ${finalizados.length}`);
  console.log(`já corretos (iguais ao histórico): ${iguais}`);
  console.log(`unidades atualizadas: ${atualizados}`);
  for (const e of exemplos) console.log(`  ${e}`);
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => prisma.$disconnect());
