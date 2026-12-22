import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Ordem de busca do consultarProcedimento:
 *   1. unidade que deu certo na última sincronização (hint) —1 chamada;
 *   2. prioritárias SEATE > GABIN > PROTOCOLO (sequenciais, na ordem);
 *   3. demais em lotes paralelos de10, vencendo a de menor posição.
 * O fetch é stubado: o SOAPAction separa listarUnidades (catálogo) de
 * consultarProcedimento (onde "existe" o processo é configurável).
 */
const CATALOGO = [
  { IdUnidade: "u-seate", Sigla: "CREMEPE/SECRET. G./SEATE", Descricao: "" },
  { IdUnidade: "u-gabin", Sigla: "CREMEPE/PRESI/GABIN", Descricao: "" },
  { IdUnidade: "u-proto", Sigla: "CREMEPE/SECRET. G./PROTOCOLO", Descricao: "" },
  { IdUnidade: "u-x", Sigla: "CREMEPE/X", Descricao: "" },
  { IdUnidade: "u-y", Sigla: "CREMEPE/Y", Descricao: "" },
];

const envelope = (conteudo: string) =>
  `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"><soapenv:Body>${conteudo}</soapenv:Body></soapenv:Envelope>`;

const fault = () =>
  envelope(`<soapenv:Fault><faultstring>Erro SEI: Procedimento não localizado</faultstring></soapenv:Fault>`);

const ok = () =>
  envelope(`<return><ProcedimentoFormatado>26.17.000000001-1</ProcedimentoFormatado><Especificacao>Esp</Especificacao></return>`);

const catalogoXml = () =>
  envelope(
    `<return>${CATALOGO.map(
      (u) =>
        `<item><Unidade><IdUnidade>${u.IdUnidade}</IdUnidade><Sigla>${u.Sigla}</Sigla><Descricao>${u.Descricao}</Descricao></Unidade></item>`,
    ).join("")}</return>`,
  );

let chamadas: string[] = [];
let comProcesso = new Set<string>();
let atraso = new Map<string, number>();

beforeEach(() => {
  vi.resetModules(); // zera o cache de unidades do módulo sei
  chamadas = [];
  comProcesso = new Set();
  atraso = new Map();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: any) => {
      const acao: string = init?.headers?.SOAPAction || "";
      if (acao.includes("listarUnidades")) return new Response(catalogoXml());
      const m = String(init?.body || "").match(/<IdUnidade>([^<]+)<\/IdUnidade>/);
      const id = m ? m[1] : "";
      chamadas.push(id); // registrado na entrada: ordem de emissão é determinística
      const ms = atraso.get(id) || 0;
      if (ms > 0) await new Promise((r) => setTimeout(r, ms));
      return new Response(comProcesso.has(id) ? ok() : fault());
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const sei = () => import("../src/services/sei.js");

describe("consultarProcedimento — ordem de busca", () => {
  it("sem unidade conhecida: SEATE → GABIN → PROTOCOLO → demais em lote paralelo", async () => {
    const { consultarProcedimento } = await sei();
    comProcesso = new Set(["u-y"]); // só a última (não-prioritária) tem o processo
    const r = await consultarProcedimento("26.17.000000001-1");
    expect(chamadas).toEqual(["u-seate", "u-gabin", "u-proto", "u-x", "u-y"]);
    expect(r.UnidadeConsulta?.IdUnidade).toBe("u-y");
  });

  it("processo na SEATE: para na1ª prioridade sem tocar nas demais", async () => {
    const { consultarProcedimento } = await sei();
    comProcesso = new Set(["u-seate"]);
    const r = await consultarProcedimento("26.17.000000001-1");
    expect(chamadas).toEqual(["u-seate"]);
    expect(r.UnidadeConsulta?.Sigla).toBe("CREMEPE/SECRET. G./SEATE");
  });

  it("ordem exigida: GABIN consultado antes de PROTOCOLO", async () => {
    const { consultarProcedimento } = await sei();
    comProcesso = new Set(["u-gabin"]);
    const r = await consultarProcedimento("26.17.000000001-1");
    expect(chamadas).toEqual(["u-seate", "u-gabin"]);
    expect(r.UnidadeConsulta?.IdUnidade).toBe("u-gabin");
  });

  it("hint acerta →1 chamada e NÃO acessa as3 prioritárias", async () => {
    // Processo com unidade que deu certo na última sincronização: é o caso
    // em que as prioridades não podem ser tocadas.
    const { consultarProcedimento } = await sei();
    comProcesso = new Set(["u-x"]);
    const r = await consultarProcedimento("26.17.000000001-1", "u-x");
    expect(chamadas).toEqual(["u-x"]);
    expect(r.UnidadeConsulta).toMatchObject({ IdUnidade: "u-x", Sigla: "CREMEPE/X" });
  });

  it("hint errado → cai nas prioritárias e registra a unidade vencedora", async () => {
    const { consultarProcedimento } = await sei();
    comProcesso = new Set(["u-seate"]);
    const r = await consultarProcedimento("26.17.000000001-1", "u-x");
    expect(chamadas).toEqual(["u-x", "u-seate"]);
    expect(r.UnidadeConsulta?.IdUnidade).toBe("u-seate");
  });

  it("lote paralelo: vence a de menor posição mesmo respondendo depois", async () => {
    const { consultarProcedimento } = await sei();
    comProcesso = new Set(["u-x", "u-y"]);
    atraso.set("u-x", 20); // u-x responde DEPOIS de u-y, mas tem posição menor
    const r = await consultarProcedimento("26.17.000000001-1");
    expect(r.UnidadeConsulta?.IdUnidade).toBe("u-x");
  });

  it("nenhuma unidade tem o processo → varre todas e lança erro", async () => {
    const { consultarProcedimento } = await sei();
    await expect(consultarProcedimento("26.17.000000001-1")).rejects.toThrow();
    expect(chamadas).toEqual(["u-seate", "u-gabin", "u-proto", "u-x", "u-y"]);
  });
});
