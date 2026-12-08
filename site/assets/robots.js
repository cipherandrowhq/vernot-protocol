// Robots page: the 3D replay loads only when asked. The Webots viewer (Apache 2.0) comes from cyberbotics.com.
(() => {
  const btn = document.getElementById("robo-3d"), stage = document.getElementById("robo-stage");
  if (!btn || !stage) return;
  btn.addEventListener("click", async () => {
    btn.disabled = true; btn.textContent = "Loading the 3D replay…";
    try {
      await Promise.race([import("https://cyberbotics.com/wwi/R2025a/WebotsView.js"),
        new Promise((_, no) => setTimeout(() => no(new Error("timeout")), 15000))]);
      const v = document.createElement("webots-view");
      for (const k of ["scene", "animation", "thumbnail"]) v.setAttribute("data-" + k, btn.dataset[k]);
      document.getElementById("robo-video")?.pause();
      stage.replaceChildren(v); stage.classList.add("is-3d");
      btn.hidden = true;
    } catch (e) {
      btn.disabled = false; btn.textContent = "3D replay unavailable here. Try again";
    }
  });
})();
