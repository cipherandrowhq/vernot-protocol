// SPDX-License-Identifier: Apache-2.0
import { fileName, type Proof, type Store } from "./core";

export const store = chrome.storage.local as unknown as Store;
export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
export const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
export const host = (url: string) => { try { return new URL(url).host || url; } catch { return url; } };

export function download(p: Proof): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(p)], { type: "application/json" }));
  a.download = fileName(p);
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
/** Shows one of the page's sections, fading it in. */
export function show(id: string): void {
  for (const s of document.querySelectorAll<HTMLElement>("[data-view]")) s.hidden = s.id !== id;
}
