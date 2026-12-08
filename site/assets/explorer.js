// Home page message explorer: format buttons switch the byte view and highlight the chart rows;
// the Size / Signed size / Speed buttons switch the chart.
{
  const mx = document.getElementById("see-it");
  if (mx) {
    const press = (sel, on) => mx.querySelectorAll(sel).forEach(b => b.setAttribute("aria-pressed", String(on(b))));
    const pick = id => {
      press("[data-fmt]", b => b.dataset.fmt === id);
      mx.querySelectorAll("[data-panel]").forEach(p => { p.hidden = p.dataset.panel !== id; });
      mx.querySelectorAll(".mx-bar").forEach(r => r.classList.toggle("on", r.dataset.for === id || (id === "nq" && r.dataset.for === "n")));
    };
    mx.querySelectorAll("[data-fmt]").forEach(b => b.addEventListener("click", () => pick(b.dataset.fmt)));
    mx.querySelectorAll("[data-show]").forEach(b => b.addEventListener("click", () => {
      press("[data-show]", x => x === b);
      mx.querySelectorAll("[data-chart]").forEach(c => { c.hidden = c.dataset.chart !== b.dataset.show; });
    }));
    pick("n");
  }
}
