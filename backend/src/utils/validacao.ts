/** Validações compartilhadas entre rotas (cadastro de usuários e criação de processos). */

/** Papéis aceitos no sistema — qualquer outro valor é rejeitado no cadastro (400). */
export const PAPEIS_VALIDOS = ["admin", "analista", "assistente"] as const;
export type Papel = (typeof PAPEIS_VALIDOS)[number];

/** `true` se `role` é um dos papéis válidos. */
export function papelValido(role: unknown): role is Papel {
  return typeof role === "string" && (PAPEIS_VALIDOS as readonly string[]).includes(role);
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
