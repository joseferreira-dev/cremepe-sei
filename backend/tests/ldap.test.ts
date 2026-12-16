import { describe, expect, it } from "vitest";
import { escaparFiltroLdap } from "../src/services/ldap.js";

describe("escaparFiltroLdap (L7: filtro LDAP)", () => {
  it("username comum passa intacto", () => {
    expect(escaparFiltroLdap("maria.silva")).toBe("maria.silva");
    expect(escaparFiltroLdap("joao_silva-2")).toBe("joao_silva-2");
  });

  it("escapa os metacaracteres RFC 4515 (\\ * ( ))", () => {
    expect(escaparFiltroLdap("a*b")).toBe("a\\*b");
    expect(escaparFiltroLdap("a(b)")).toBe("a\\(b\\)");
    expect(escaparFiltroLdap("a\\b")).toBe("a\\\\b");
  });

  it("impede quebra de filtro/injeção", () => {
    // sem escape: fecha o filtro e injeta uma condição extra
    const malicioso = "x)(|(sAMAccountName=*";
    const escapado = escaparFiltroLdap(malicioso);
    // escapa apenas \ * ( ) — o | não é metacaracter RFC4515
    expect(escapado).toBe("x\\)\\(|\\(sAMAccountName=\\*");
    expect(escapado.includes(")(")).toBe(false);
  });
});
