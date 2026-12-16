import { describe, expect, it } from "vitest";
import { criarSerializador } from "../src/utils/concorrencia.js";

/** Promise controlada para ordenar os passos do teste. */
function controlada<T>() {
  let resolver!: (v: T) => void;
  let rejeitar!: (e: unknown) => void;
  const promessa = new Promise<T>((res, rej) => {
    resolver = res;
    rejeitar = rej;
  });
  return { promessa, resolver, rejeitar };
}

describe("criarSerializador (M10: syncs concorrentes do mesmo processo)", () => {
  it("chamadas simultâneas da mesma chave executam UMA vez e compartilham o resultado", async () => {
    const executar = criarSerializador();
    let execucoes = 0;
    const controlada1 = controlada<string>();

    const fn = () => {
      execucoes++;
      return controlada1.promessa;
    };

    const a = executar("proc-1", fn);
    const b = executar("proc-1", fn);
    expect(execucoes).toBe(1);

    controlada1.resolver("resultado");
    await expect(a).resolves.toBe("resultado");
    await expect(b).resolves.toBe("resultado");
    expect(execucoes).toBe(1);
  });

  it("chaves diferentes executam em paralelo", async () => {
    const executar = criarSerializador();
    const c1 = controlada<string>();
    const c2 = controlada<string>();
    let iniciadas = 0;

    const p1 = executar("proc-1", () => {
      iniciadas++;
      return c1.promessa;
    });
    const p2 = executar("proc-2", () => {
      iniciadas++;
      return c2.promessa;
    });
    expect(iniciadas).toBe(2); // ambas rodando ao mesmo tempo

    c1.resolver("um");
    c2.resolver("dois");
    await expect(p1).resolves.toBe("um");
    await expect(p2).resolves.toBe("dois");
  });

  it("após concluir, a próxima chamada da mesma chave executa de novo", async () => {
    const executar = criarSerializador();
    let execucoes = 0;
    const fn = async () => ++execucoes;

    await executar("proc-1", fn);
    await executar("proc-1", fn);
    expect(execucoes).toBe(2);
  });

  it("rejeição propaga a todos os esperadores e libera a chave", async () => {
    const executar = criarSerializador();
    let execucoes = 0;
    const fn = async () => {
      execucoes++;
      throw new Error("sei exploded");
    };

    const a = executar("proc-1", fn);
    const b = executar("proc-1", fn);
    await expect(a).rejects.toThrow("sei exploded");
    await expect(b).rejects.toThrow("sei exploded");
    expect(execucoes).toBe(1); // segunda chamada compartilhou a execução que falhou

    await expect(executar("proc-1", fn)).rejects.toThrow("sei exploded"); // fila limpa → executa de novo
    expect(execucoes).toBe(2);
  });
});
