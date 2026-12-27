/** A local view is pinned to one page, independent of MCP tab selection. */
export type ManualInput =
  | { kind: "click"; x: number; y: number }
  | { kind: "scroll"; x: number; y: number; deltaY: number }
  | { kind: "text"; text: string }
  | { kind: "key"; key: string; shift: boolean };

export interface ManualPage {
  id: string;
  frame(): Promise<{ image: string; origin: string }>;
  input(event: ManualInput, expectedOrigin: string): Promise<void>;
  dispose(): void;
}

export function pageOrigin(url: string): string {
  const parsed = new URL(url);
  return parsed.origin === "null" ? parsed.protocol : parsed.origin;
}
