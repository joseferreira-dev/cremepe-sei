/**
 * Guarda de resposta obsoleta: controla rodadas de carregamento assíncrono.
 *
 * `proxima()` marca o início de uma nova rodada (ex.: troca de processo/aba);
 * respostas iniciadas em rodadas anteriores não passam no `vigente()` e são
 * descartadas — evita que uma resposta lenta sobrescreva o estado da tela
 * atual (bug clássico de corrida ao trocar rápido de vista).
 */
export function criarGuardaResposta() {
  let ultima = 0;
  return {
    /** Inicia uma nova rodada e devolve seu id. */
    proxima: () => ++ultima,
    /** Id da rodada em execução, sem avançá-la (para uso em handlers). */
    atual: () => ultima,
    /** `true` se o id ainda pertence à rodada mais recente. */
    vigente: (id: number) => id === ultima,
  };
}
