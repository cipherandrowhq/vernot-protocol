// SPDX-License-Identifier: Apache-2.0
// Changes to one saved page, one at a time across the popup and the Saved pages screen, so a slow answer can't bring
// back a page that was deleted meanwhile or leave a link nobody can end.
import type { Proof, Store } from "./core";
import { ShareError, addTime, endLink, makeLink, newLink, type Net, type PageLink } from "./share";

/** `pending`: its secrets are kept but the service has not answered yet. Trying again uses the same ones. */
type Kept = PageLink & { pending?: true };
const linkKey = (id: string) => `link:${id}`;
const alone = <T>(id: string, f: () => Promise<T>): Promise<T> => (globalThis.navigator?.locks ? navigator.locks.request(`page:${id}`, f) as Promise<T> : f());
const saved = async (store: Store, id: string): Promise<Proof> => {
  const p = (await store.get(id))[id] as Proof | undefined;
  if (!p) throw new Error("This page was deleted.");
  return p;
};
const kept = async (store: Store, id: string): Promise<Kept | null> => {
  const l = (await store.get(linkKey(id)))[linkKey(id)] as Kept | undefined;
  return l && Date.parse(l.expires_at) > Date.now() ? l : null;
};

/** The working link of a saved page. */
export async function linkFor(store: Store, id: string): Promise<PageLink | null> {
  const l = await kept(store, id);
  return l && !l.pending ? l : null;
}
export const timeSaved = (store: Store, id: string, net: Net = {}): Promise<Proof> => alone(id, async () => {
  const p = await saved(store, id);
  if (p.time) return p;
  const dated = await addTime(p, net);
  await store.set({ [id]: dated });
  return dated;
});
/** The secrets are kept before anything is sent, so closing the popup halfway never leaves a link that can't be ended. */
export const linkSaved = (store: Store, id: string, net: Net = {}): Promise<PageLink> => alone(id, async () => {
  const p = await saved(store, id), had = await kept(store, id);
  if (had && !had.pending) return had;
  const l = had ?? await newLink();
  await store.set({ [linkKey(id)]: { ...l, pending: true } });
  let made: PageLink;
  try { made = await makeLink(p, net, l); } catch (e) {
    // Refused for its size, so nothing was stored.
    if (e instanceof ShareError && e.code === "too_large") await store.remove(linkKey(id));
    throw e;
  }
  await store.set({ [linkKey(id)]: made });
  return made;
});
const end = async (store: Store, id: string, net: Net): Promise<void> => {
  const l = await kept(store, id);
  // A pending link was never shown to anyone, so nobody can open it: failing to end it must not hold up a delete.
  if (l) await endLink(l, net, !!l.pending).catch((e) => { if (!l.pending) throw e; });
  await store.remove(linkKey(id));
};
export const endSaved = (store: Store, id: string, net: Net = {}): Promise<void> => alone(id, () => end(store, id, net));
/** Its link goes first: once the page is forgotten, nothing here could end it. */
export const forget = (store: Store, id: string, net: Net = {}): Promise<void> => alone(id, async () => {
  try { await end(store, id, net); } catch (e) { throw e instanceof ShareError ? new Error(`Not deleted: its link could not be ended. ${e.message}`) : e; }
  await store.remove(id);
});
