/**
 * Serializa execuções por chave: chamadas simultâmes da MESMA chave compartilham
 * a mesma promise (uma única execução), enquanto chaves diferentes rodam em
 * paralelo. Usado para impedir syncs concorrentes do mesmo processo (lost
 * update: duas execuções leem o mesmo estado e a última grava por cima).
 *
 * A fila é limpa ao final (sucesso ou falha) — chamadas futuras executam de novo.
 */
export function criarSerializador() {
  const emAndamento = new Map<string, Promise<unknown>>();

  return function executar<T>(chave: string, fn: () => Promise<T>): Promise<T> {
    const pendente = emAndamento.get(chave);
    if (pendente) return pendente as Promise<T>;

    const promessa = (async () => fn())().finally(() => emAndamento.delete(chave));
    emAndamento.set(chave, promessa);
    return promessa as Promise<T>;
  };
}
