import { describe, expect, it } from "vitest";
import { eReembolso, regraDeConteudo } from "../src/services/encaminhamento.js";

/** Monta um e-mail estruturado (passa pelo gate de documento estruturado). */
const EMAIL = (assunto: string, corpo: string) =>
  `Setor de Protocolo e Arquivo SEPROA <protocolo@cremepe.org.br>\n${assunto}\n1 mensagem\nJoao Silva\nPara: "protocolo@cremepe.org.br" <protocolo@cremepe.org.br>\n\n${corpo}`;

describe("eReembolso", () => {
  it("prefixos inequívocos disparam", () => {
    expect(eReembolso("Pedido de reembolso de valores pagos")).toBe(true);
    expect(eReembolso("Solicito restituição da anuidade")).toBe(true);
    expect(eReembolso("Estorno do pagamento em duplicidade")).toBe(true);
  });

  it("'ressarcimento' NÃO é reembolso (cancelamento de inscrição → SEATE)", () => {
    expect(eReembolso("Pedido de ressarcimento proporcional de valores já pagos")).toBe(false);
  });

  it("'devolução' só vale com termo de dinheiro por perto; documento nunca vale", () => {
    expect(eReembolso("Solicito a devolução do certificado original")).toBe(false);
    expect(eReembolso("Solicito a devolução dos valores pagos pela anuidade")).toBe(true);
  });

  it("texto sem relação com dinheiro → false", () => {
    expect(eReembolso("Pedido de segunda via de guia")).toBe(false);
  });
});

describe("regraDeConteudo", () => {
  it("regras por assunto do e-mail estruturado", () => {
    expect(regraDeConteudo(EMAIL("Consulta sobre parecer", "Segue consulta para análise."))).toBe(
      "CREMEPE/SECRET. G./SEBIB",
    );
    expect(regraDeConteudo(EMAIL("Renovação carteira CIM", "Solicito renovação da carteira."))).toBe(
      "CREMEPE/SECRET. G./SEATE",
    );
    expect(regraDeConteudo(EMAIL("Pagamento duplo da anuidade", "Houve pagamento duplo no ano."))).toBe(
      "CREMEPE/TESOURARIA/SERECRED",
    );
    expect(regraDeConteudo(EMAIL("Segunda via da guia", "Preciso da segunda via."))).toBe(
      "CREMEPE/TESOURARIA/SECON",
    );
    expect(regraDeConteudo(EMAIL("Exclusão de débito de anuidade", "Solicito exclusão da dívida."))).toBe(
      "CREMEPE/TESOURARIA/SECON",
    );
  });

  it("família GABIN (cabeçalho combinado)", () => {
    expect(regraDeConteudo(EMAIL("Documento para não dobra de plantão", "Segue declaração."))).toBe(
      "CREMEPE/PRESI/GABIN",
    );
    expect(regraDeConteudo(EMAIL("Roubo de CARIMBO de Dra Débora", "Segue boletim de ocorrência."))).toBe(
      "CREMEPE/PRESI/GABIN",
    );
    expect(regraDeConteudo(EMAIL("Denúncia", "denuncia encaminhada pelo portal do cremepe"))).toBe(
      "CREMEPE/PRESI/GABIN",
    );
    expect(regraDeConteudo(EMAIL("MPPE - notícias de fato", "Encaminho ao Ministerio Publico."))).toBe(
      "CREMEPE/PRESI/GABIN",
    );
  });

  it("regras especiais: CEM, útero → SEBIB, CNPJ → SEATE", () => {
    expect(regraDeConteudo(EMAIL("Comitê de ética - eleição", "Convocação do colegiado."))).toBe(
      "CREMEPE/VIP/CP/CEM",
    );
    expect(regraDeConteudo(EMAIL("Cessão temporária de útero", "Parecer da Res. CFM 2320."))).toBe(
      "CREMEPE/SECRET. G./SEBIB",
    );
    expect(regraDeConteudo(EMAIL("Cadastro Nacional da Pessoa Jurídica", "CNPJ anexado."))).toBe(
      "CREMEPE/SECRET. G./SEATE",
    );
  });

  it("sem regra ou sem estrutura → null", () => {
    expect(regraDeConteudo(EMAIL("Assunto qualquer", "corpo sem regra aplicável"))).toBeNull();
    expect(regraDeConteudo("texto solto sem cabeçalho de e-mail")).toBeNull();
    expect(regraDeConteudo("descrição curta demais")).toBeNull();
  });
});
