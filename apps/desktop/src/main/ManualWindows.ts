import { BrowserWindow, ipcMain } from "electron";
import { join } from "node:path";
import type { EngineRouter } from "./engineRouter.ts";
import type { ManualInput, ManualPage } from "./ManualPage.ts";

interface View {
  id: string;
  win: BrowserWindow;
  page?: ManualPage;
  input: Promise<void>;
}

// No remote document, external script or general-purpose preload bridge.
// Page pixels and manual input stay local and never enter the MCP activity log.
const html = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<style>
body { margin:0; background:#101218; color:#edf1fa; font:13px system-ui; display:flex; flex-direction:column; height:100vh }
header { padding:12px 16px; display:flex; align-items:center; gap:14px; border-bottom:1px solid #343844 }
select { max-width:36%; background:#222633; color:inherit; border:1px solid #484f63; padding:6px; border-radius:6px }
strong { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; flex:1 }
main { min-height:0; flex:1; display:grid; place-items:center; grid-template:100% / 100% }
img { max-width:100%; max-height:100%; outline:none }
footer { padding:8px 16px; color:#bbc3d6 }
</style></head><body><header>Live session<select aria-label="Tab"></select><strong>Connecting…</strong></header>
<main><img tabindex="0" draggable="false" alt="Waiting for the page"></main>
<footer>Click the page to type. Closing this window keeps the profile running.</footer></body></html>`;

export class ManualWindows {
  private readonly views = new Map<string, View>();

  constructor(private readonly driver: EngineRouter, private readonly name: (id: string) => string) {
    ipcMain.handle("manual:frame", async (event, target?: string) => {
      const view = this.view(event.sender.id);
      const { targetInfos } = await driver.listTabs(view.id) as {
        targetInfos: Array<{ targetId: string; type: string; title?: string; url: string }>;
      };
      const tabs = targetInfos.filter(t => t.type === "page")
        .map(t => ({ id: t.targetId, label: t.title || t.url.split(/[?#]/)[0] || "Tab" }));
      if (target && !tabs.some(t => t.id === target)) throw new Error("Page closed");
      if (!view.page || (target && target !== view.page.id) || !tabs.some(t => t.id === view.page?.id)) {
        const page = await driver.manualPage(view.id, target ?? (view.page ? tabs[0]?.id : undefined));
        if (view.win.isDestroyed()) { page.dispose(); return; }
        view.page?.dispose();
        view.page = page;
      }
      const page = view.page;
      return { ...await page.frame(), target: page.id, tabs };
    });
    ipcMain.handle("manual:input", async (event, target: string, origin: string, input: ManualInput) => {
      const view = this.view(event.sender.id);
      const page = view.page;
      if (!page || page.id !== target || !view.win.isFocused()) return;
      view.input = view.input.then(async () => {
        if (view.page === page && !view.win.isDestroyed() && view.win.isFocused()) await page.input(input, origin);
      }).catch(() => {});
      await view.input;
    });
  }

  private view(sender: number): View {
    for (const view of this.views.values()) {
      if (!view.win.isDestroyed() && view.win.webContents.id === sender) return view;
    }
    throw new Error("Unknown manual window");
  }

  async show(id: string): Promise<void> {
    const existing = this.views.get(id);
    if (existing) {
      existing.win.showInactive();
      return;
    }
    const win = new BrowserWindow({
      title: this.name(id) + " — Live session",
      width: 1152, height: 800, show: false, backgroundColor: "#101218",
      webPreferences: {
        preload: join(__dirname, "../preload/manual.mjs"),
        sandbox: false, contextIsolation: true, nodeIntegration: false,
      },
    });
    const view: View = { id, win, input: Promise.resolve() };
    this.views.set(id, view);
    this.driver.desktopViews.add(id);
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", event => event.preventDefault());
    win.once("closed", () => {
      view.page?.dispose();
      this.views.delete(id);
      this.driver.desktopViews.delete(id);
    });
    try {
      await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
      if (!win.isDestroyed()) win.showInactive();
    } catch (error) {
      if (!win.isDestroyed()) win.destroy();
      throw error;
    }
  }

  dismiss(id: string): void {
    this.views.get(id)?.win.destroy();
  }
}
