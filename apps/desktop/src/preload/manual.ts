import { ipcRenderer } from "electron";
import type { ManualInput } from "../main/ManualPage";

function init(): void {
  const img = document.querySelector("img")!;
  const origin = document.querySelector("strong")!;
  const select = document.querySelector("select")!;
  let target = "";
  let requested: string | undefined;
  let lastTabs = "";
  select.onchange = () => {
    requested = select.value;
    target = "";
    img.blur();
  };

  async function refresh(): Promise<void> {
    try {
      if (document.hidden) return;
      const wanted = requested;
      const frame = await ipcRenderer.invoke("manual:frame", wanted);
      if (requested !== wanted) return;
      requested = undefined;
      if (target !== frame.target || origin.textContent !== frame.origin) img.blur();
      target = frame.target;
      origin.textContent = frame.origin;
      img.src = "data:image/jpeg;base64," + frame.image;
      const key = JSON.stringify(frame.tabs);
      if (lastTabs !== key) {
        select.replaceChildren(...frame.tabs.map((tab: { label: string; id: string }) =>
          new Option(tab.label, tab.id)));
        lastTabs = key;
      }
      select.value = target;
    } catch {
      requested = undefined;
      target = "";
      img.blur();
      origin.textContent = "Waiting for a page…";
    } finally {
      setTimeout(() => void refresh(), document.hidden ? 800 : 150);
    }
  }

  const input = (action: ManualInput) => {
    if (target) void ipcRenderer.invoke("manual:input", target, origin.textContent, action).catch(() => {});
  };
  const point = (e: MouseEvent) => {
    const rect = img.getBoundingClientRect();
    return { x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height };
  };
  img.onclick = e => { img.focus(); input({ kind: "click", ...point(e) }); };
  img.onwheel = e => {
    e.preventDefault();
    input({ kind: "scroll", ...point(e), deltaY: e.deltaY });
  };
  img.onpaste = e => {
    e.preventDefault();
    const text = e.clipboardData?.getData("text/plain");
    if (text) input({ kind: "text", text });
  };
  img.onkeydown = e => {
    if (e.metaKey || e.ctrlKey || e.isComposing) return;
    if (e.key.length === 1) input({ kind: "text", text: e.key });
    else if (/^(Enter|Tab|Backspace|Escape|Delete|Arrow(Up|Down|Left|Right))$/.test(e.key)) {
      input({ kind: "key", key: e.key, shift: e.shiftKey });
    } else return;
    e.preventDefault();
  };
  void refresh();
}

if (document.readyState === "loading") window.addEventListener("DOMContentLoaded", init);
else init();
