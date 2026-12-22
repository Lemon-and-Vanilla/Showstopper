/* Small text helpers with no imports of their own, so any file can use them without an import loop. */

/** Escape text for putting into HTML (attributes too). */
const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (s: unknown): string => String(s ?? "").replace(/[&<>"']/g, c => ENTITIES[c]);

/** "1 light", "3 lights". */
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
