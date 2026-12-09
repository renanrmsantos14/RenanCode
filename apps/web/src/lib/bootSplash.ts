const FADE_SAFETY_TIMEOUT_MS = 400;

// The splash stays above the mounting app so the first interactive frame is not delayed.
export function dismissBootSplash() {
  const splash = document.getElementById("boot-shell");
  if (!splash || splash.querySelector("#boot-error")) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    splash.remove();
    return;
  }
  const remove = () => splash.remove();
  splash.addEventListener("transitionend", (event) => {
    if (event.target === splash && event.propertyName === "opacity") remove();
  });
  window.setTimeout(remove, FADE_SAFETY_TIMEOUT_MS);
  splash.classList.add("boot-shell-leaving");
}
