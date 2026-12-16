import type { Process } from "../types";

/**
 * Andamento mais recente PARA EXIBIÇÃO: o topo do histórico (`andamentos[0]`,
 * ordenado do mais recente para o mais antigo) quando existe.
 *
 * O campo `ultimoAndamento` vem do `UltimoAndamento` do SEI, que EXCLUI certos
 * tipos de evento (ex.: "Assinado Documento", "Bloco ... disponibilizado") —
 * por isso pode ficar mais antigo que o próprio histórico (caso de ~1.400
 * processos). Sem histórico, cai no campo.
 */
export function ultimoAndamentoVisivel(p: Pick<Process, "andamentos" | "ultimoAndamento">) {
  return p.andamentos.length > 0 ? p.andamentos[0] : p.ultimoAndamento;
}
