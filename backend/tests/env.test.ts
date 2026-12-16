import { describe, expect, it } from "vitest";
import { resolverJwtSecret } from "../src/config/env.js";

describe("resolverJwtSecret (L6: segredo do JWT)", () => {
  it("produção SEM JWT_SECRET → lança (nunca cai no fallback público)", () => {
    expect(() => resolverJwtSecret(undefined, "production")).toThrow(/JWT_SECRET/);
    expect(() => resolverJwtSecret("", "production")).toThrow(/JWT_SECRET/);
  });

  it("desenvolvimento sem segredo → usa o fallback local", () => {
    expect(resolverJwtSecret(undefined, "development")).toBe("cremepe-sei-dev-secret");
    expect(resolverJwtSecret(undefined, undefined)).toBe("cremepe-sei-dev-secret");
  });

  it("segredo definido → usa o definido (inclusive em produção)", () => {
    expect(resolverJwtSecret("segredo-forte", "production")).toBe("segredo-forte");
  });
});
