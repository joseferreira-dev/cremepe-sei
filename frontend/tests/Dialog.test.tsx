import { afterEach, describe, expect, it } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { DialogProvider, useDialog } from "../src/components/ui/Dialog";

// Sem globals do Vitest o auto-cleanup do Testing Library não é registrado —
// sem isto cada teste acumula o DOM anterior e os queries acham duplicatas.
afterEach(cleanup);

/** Captura a promise devolvida pelo diálogo para asserção. */
let promessa: Promise<boolean> | null = null;

function Probe() {
  const dialog = useDialog();
  return (
    <div>
      <button onClick={() => { promessa = dialog.errorRetry("Falhou de novo", "Erro"); }}>abrir-retry</button>
      <button onClick={() => { promessa = dialog.confirm("Apagar isto?"); }}>abrir-confirm</button>
      <button onClick={() => { promessa = dialog.alert("Só aviso"); }}>abrir-alert</button>
      <button onClick={() => { promessa = dialog.confirm("Primeiro diálogo"); void dialog.alert("Segundo diálogo"); }}>abrir-dois</button>
    </div>
  );
}

function abrir(tipo: "retry" | "confirm" | "alert" | "dois") {
  const r = render(
    <DialogProvider>
      <Probe />
    </DialogProvider>,
  );
  const rotulo =
    tipo === "retry" ? "abrir-retry" : tipo === "confirm" ? "abrir-confirm" : tipo === "alert" ? "abrir-alert" : "abrir-dois";
  fireEvent.click(screen.getByText(rotulo));
  return r;
}

describe("Dialog", () => {
  it("errorRetry oferece Tentar novamente (true) e Fechar (false)", async () => {
    abrir("retry");
    expect(screen.getByText("Erro")).toBeTruthy();
    expect(screen.getByText("Falhou de novo")).toBeTruthy();

    fireEvent.click(screen.getByText("Tentar novamente"));
    await expect(promessa!).resolves.toBe(true);
  });

  it("errorRetry: Fechar resolve false", async () => {
    abrir("retry");
    fireEvent.click(screen.getByText("Fechar"));
    await expect(promessa!).resolves.toBe(false);
  });

  it("errorRetry: clique no fundo também fecha (false)", async () => {
    abrir("retry");
    const fundo = document.querySelector(".bg-black\\/40") as HTMLElement;
    fireEvent.click(fundo);
    await expect(promessa!).resolves.toBe(false);
  });

  it("confirm tem Confirmar/Cancelar e resolve true/false", async () => {
    abrir("confirm");
    // "Confirmar" é título do diálogo E botão — isola pelo papel.
    expect(screen.getByRole("button", { name: "Confirmar" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancelar" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    await expect(promessa!).resolves.toBe(false);
  });

  it("confirm: Confirmar resolve true", async () => {
    abrir("confirm");
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    await expect(promessa!).resolves.toBe(true);
  });

  it("alert tem apenas OK e cumpre a promise (resolve undefined)", async () => {
    abrir("alert");
    expect(screen.getByRole("button", { name: "OK" })).toBeTruthy();
    expect(screen.queryByText("Cancelar")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    await expect(promessa!).resolves.toBeUndefined();
  });

  it("M2: abrir novo diálogo substitui o anterior — o promise antigo resolve false (nunca fica pendurado)", async () => {
    abrir("dois");
    // o confirm foi substituído pelo alert
    expect(screen.queryByText("Primeiro diálogo")).toBeNull();
    expect(screen.getByText("Segundo diálogo")).toBeTruthy();
    await expect(promessa!).resolves.toBe(false);
  });
});
