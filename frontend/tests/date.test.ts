import { describe, expect, it } from "vitest";
import { formatDataPtBR } from "../src/utils/date";

describe("formatDataPtBR", () => {
  it("vazio → travessão", () => {
    expect(formatDataPtBR(null)).toBe("—");
    expect(formatDataPtBR(undefined)).toBe("—");
    expect(formatDataPtBR("")).toBe("—");
    expect(formatDataPtBR("   ")).toBe("—");
  });

  it("data BR curta é normalizada com zeros à esquerda", () => {
    expect(formatDataPtBR("1/2/2023")).toBe("01/02/2023");
    expect(formatDataPtBR("31/03/2023")).toBe("31/03/2023");
  });

  it("data BR com hora: hora só quando solicitado", () => {
    expect(formatDataPtBR("28/07/2026 13:45:09")).toBe("28/07/2026");
    expect(formatDataPtBR("28/07/2026 13:45:09", true)).toBe("28/07/2026 13:45:09");
  });

  it("data ISO vira data BR (sem Invalid Date)", () => {
    expect(formatDataPtBR("2026-07-28T13:45:09.000Z")).toBe("28/07/2026");
    expect(formatDataPtBR("2026-07-28T12:00:00Z")).toBe("28/07/2026");
  });

  it("valor não reconhecido volta original", () => {
    expect(formatDataPtBR("abc")).toBe("abc");
  });
});
