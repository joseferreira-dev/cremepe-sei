/** Validações compartilhadas entre rotas (cadastro de usuários e criação de processos). */

/** Papéis aceitos no sistema — qualquer outro valor é rejeitado no cadastro (400). */
export const PAPEIS_VALIDOS = ["admin", "analista", "assistente"] as const;
export type Papel = (typeof PAPEIS_VALIDOS)[number];

/** `true` se `role` é um dos papéis válidos. */
export function papelValido(role: unknown): role is Papel {
  return typeof role === "string" && (PAPEIS_VALIDOS as readonly string[]).includes(role);
}

/** Limite de tags por processo (evita payloads absurdos / createMany gigante). */
export const LIMITE_TAGS_PROCESSO = 100;

/**
 * Normaliza a lista de `tagIds` enviada em `PUT /processos/:id`.
 * Aceita só strings não vazias, deduplica e impõe o limite — qualquer coisa
 * fora disso é rejeitado ANTES de mexer nas associações do processo.
 */
export function normalizarTagIds(tagIds: unknown): { ok: true; ids: string[] } | { ok: false; erro: string } {
  if (!Array.isArray(tagIds)) return { ok: false, erro: "Lista de tags inválida." };
  if (tagIds.length > LIMITE_TAGS_PROCESSO) {
    return { ok: false, erro: `Máximo de ${LIMITE_TAGS_PROCESSO} tags por processo.` };
  }
  const vistos = new Set<string>();
  for (const t of tagIds) {
    if (typeof t !== "string" || !t.trim()) {
      return { ok: false, erro: "Identificador de tag inválido." };
    }
    vistos.add(t);
  }
  return { ok: true, ids: [...vistos] };
}

/**
 * Formato do número de processo no SEI: `NN.N(1-3).NNNNNNNNN-N`
 * (ex.: `26.17.000006335-4`, `26.0.000009376-8`). Confirmado em 100% dos
 * processos da base. O valor é interpolado no envelope XML do SEI — qualquer
 * coisa fora do padrão é rejeitada antes de qualquer consulta SOAP (fecha
 * injeção XML na requisição autenticada por credencial de serviço).
 */
export function ehNumeroSeiValido(numero: unknown): numero is string {
  return typeof numero === "string" && /^\d{2}\.\d{1,3}\.\d{9}-\d$/.test(numero.trim());
}
