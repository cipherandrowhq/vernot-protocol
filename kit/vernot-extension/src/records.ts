// SPDX-License-Identifier: Apache-2.0
import { browserKey, checkProof, listProofs, pageOf, signedAt } from "./core";
import { $, download, host, store, when } from "./ui";

const el = (tag: string, cls: string, text: string) => Object.assign(document.createElement(tag), { className: cls, textContent: text });
const button = (text: string, label: string, onclick: () => void) => {
  const b = Object.assign(el("button", "quiet", text), { onclick });
  b.setAttribute("aria-label", label);
  return b;
};

async function list(): Promise<void> {
  const all = await listProofs(store);
  $("empty").hidden = all.length > 0;
  $("list").replaceChildren(...all.map(([id, p]) => {
    const page = pageOf(p), li = document.createElement("li"), name = page.title || host(page.url);
    const info = el("div", "info", "");
    info.append(el("b", "", name), el("span", "soft", `${host(page.url)} · ${when(signedAt(p))} · ${page.selection ? "selected text" : "whole page"}`));
    // The first click asks, the second deletes: no dialog, and no slip of the mouse.
    const del = button("Delete", `Delete ${name}`, () => {
      if (del.dataset.sure) {
        li.classList.add("gone");
        const done = () => void store.remove(id).then(list);
        matchMedia("(prefers-reduced-motion: reduce)").matches ? done() : setTimeout(done, 180);
        return;
      }
      del.dataset.sure = "1";
      del.textContent = "Delete for good?";
      setTimeout(() => { delete del.dataset.sure; del.textContent = "Delete"; }, 4000);
    });
    li.append(info, button("Download", `Download ${name}`, () => download(p)), del);
    return li;
  }));
}

async function check(file: File | undefined): Promise<void> {
  if (!file) return;
  const r = await checkProof(await file.text()), out = $("result");
  out.className = r.ok ? "good" : "bad";
  if (r.ok) {
    const mine = r.keyId === (await browserKey(store)).keyId;
    out.replaceChildren(
      el("b", "", "Unchanged since it was signed"),
      el("span", "", `${r.page.title || r.page.url} · signed ${when(r.signedAt)} by the signer's clock`),
      el("span", "", mine ? "Signed by this browser." : "Signed by another key. Ask the sender to read you theirs, and compare:"),
      ...(mine ? [] : [el("code", "", r.keyId)]),
      el("pre", "", r.page.text),
    );
  } else out.replaceChildren(el("b", "", "Does not check out"), el("span", "", r.reason));
  out.hidden = false;
}

const drop = $("drop"), file = $<HTMLInputElement>("file");
file.onchange = () => { void check(file.files?.[0]); file.value = ""; };
drop.ondragover = (e) => { e.preventDefault(); drop.classList.add("over"); };
drop.ondragleave = () => drop.classList.remove("over");
drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove("over"); void check(e.dataTransfer?.files[0]); };
void browserKey(store).then((id) => { $("key").textContent = id.keyId; });
void list();
