import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

vi.mock("../src/api", () => ({
  listTags: vi.fn(),
  createTag: vi.fn(),
  updateTag: vi.fn(),
  deleteTag: vi.fn(),
}));

import TagsManager from "../src/components/TagsManager";
import { DialogProvider } from "../src/components/ui/Dialog";
import { listTags, createTag, deleteTag } from "../src/api";
import type { Tag } from "../src/types";

const TAG: Tag = { id: "t1", name: "Urgente", color: "#EF4444" };

const renderTags = () =>
  render(
    <DialogProvider>
      <TagsManager />
    </DialogProvider>,
  );

beforeEach(() => vi.clearAllMocks());
afterEach(() => cleanup());

describe("TagsManager", () => {
  it("M3: excluir pede confirmação — Cancelar não apaga nada", async () => {
    (listTags as any).mockResolvedValue([TAG]);
    (deleteTag as any).mockResolvedValue({});
    renderTags();

    fireEvent.click(await screen.findByTitle("Excluir tag"));
    expect(screen.getByText("Tem certeza que deseja excluir esta tag?")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));

    await waitFor(() => expect(screen.queryByText("Tem certeza que deseja excluir esta tag?")).toBeNull());
    expect(deleteTag).not.toHaveBeenCalled();
    expect(screen.getAllByText("Urgente").length).toBeGreaterThan(0); // tag continua lá (nome + badge)
  });

  it("M3: Confirmar executa a exclusão", async () => {
    (listTags as any).mockResolvedValue([TAG]);
    (deleteTag as any).mockResolvedValue({});
    renderTags();

    fireEvent.click(await screen.findByTitle("Excluir tag"));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));

    await waitFor(() => expect(deleteTag).toHaveBeenCalledWith("t1"));
    await waitFor(() => expect(screen.queryByText("Urgente")).toBeNull());
  });

  it("M3: duplo clique em 'Criar Tag' cria UMA tag", async () => {
    (listTags as any).mockResolvedValue([]);
    let confirmar!: (v: Tag) => void;
    (createTag as any).mockImplementation(() => new Promise((res) => { confirmar = res; }));
    renderTags();

    fireEvent.click(screen.getByText("Nova Tag"));
    fireEvent.change(screen.getByPlaceholderText("Ex: Urgente"), { target: { value: "Nova" } });
    const salvar = screen.getByRole("button", { name: "Criar Tag" });
    fireEvent.click(salvar);
    fireEvent.click(salvar); // segundo clique: botão desabilitado + guarda `saving`

    expect((createTag as any).mock.calls.length).toBe(1);

    confirmar({ id: "t2", name: "Nova", color: "#009C60" });
    await waitFor(() => expect(screen.queryByPlaceholderText("Ex: Urgente")).toBeNull());
    expect((createTag as any).mock.calls.length).toBe(1);
  });

  it("M5: falha ao carregar mostra o erro, não 'nenhuma tag'", async () => {
    (listTags as any).mockRejectedValue(new Error("boom"));
    renderTags();
    await screen.findByText("Erro ao carregar as tags. Recarregue a página.");
    expect(screen.queryByText("Nenhuma tag criada ainda.")).toBeNull();
  });
});
