import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { Modal } from "../components/atoms/Modal";

test("a mounted profile editor can be dismissed after each reopen", () => {
  const onClose = vi.fn();
  const editor = (open: boolean) => (
    <Modal open={open} onClose={onClose} title="Edit profile">
      Profile settings
    </Modal>
  );
  const { rerender } = render(editor(true));
  const close = () => fireEvent.click(screen.getByRole("button", { name: "Close" }));
  close();
  expect(onClose).toHaveBeenCalledTimes(1);

  rerender(editor(false));
  rerender(editor(true));
  close();
  expect(onClose).toHaveBeenCalledTimes(2);

  rerender(editor(false));
  rerender(editor(true));
  fireEvent.keyDown(window, { key: "Escape" });
  expect(onClose).toHaveBeenCalledTimes(3);

  rerender(editor(false));
  rerender(editor(true));
  fireEvent.mouseDown(screen.getByRole("presentation"));
  expect(onClose).toHaveBeenCalledTimes(4);
});
