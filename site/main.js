const menu = document.querySelector(".menu");
const nav = document.getElementById("nav");
menu.hidden = false;
function setMenu(open) {
  menu.setAttribute("aria-expanded", String(open));
}
menu.addEventListener("click", () => setMenu(menu.getAttribute("aria-expanded") !== "true"));
nav.addEventListener("click", () => setMenu(false));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && menu.getAttribute("aria-expanded") === "true") {
    setMenu(false);
    menu.focus();
  }
});

const tour = document.querySelector(".tour");
const picker = tour.querySelector("select");
const steps = Array.from(picker.options);
const chapters = tour.querySelector(".chapters");
const play = tour.querySelector(".play");
const shot = tour.querySelector(".shot");
const screenshot = shot.querySelector("img");
const caption = tour.querySelector(".caption");
const dialog = document.getElementById("screenshot");
const themes = tour.querySelectorAll("[data-theme]");
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
let theme = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
let timer;
let zoom;
const duration = 6500;
const progress = tour.querySelector(".progress");

for (const group of picker.children) {
  const chapter = document.createElement("div");
  const heading = document.createElement("button");
  heading.textContent = group.label;
  heading.addEventListener("click", () => jump(group.firstElementChild.index));
  chapter.append(heading);
  for (const option of group.children) {
    const button = document.createElement("button");
    button.textContent = option.label;
    button.addEventListener("click", () => jump(option.index));
    chapter.append(button);
  }
  chapters.append(chapter);
}

function show(index) {
  picker.selectedIndex = (index + steps.length) % steps.length;
  const step = steps[picker.selectedIndex];
  for (const [i, group] of Array.from(picker.children).entries()) {
    const chapter = chapters.children[i];
    const active = group === step.parentElement;
    chapter.firstElementChild.setAttribute("aria-expanded", String(active));
    for (const [j, option] of Array.from(group.children).entries()) {
      const button = chapter.children[j + 1];
      button.hidden = !active;
      button.setAttribute("aria-current", option === step ? "step" : "false");
    }
  }
  for (const button of themes) {
    button.setAttribute("aria-pressed", String(button.dataset.theme === theme));
  }
  const url = "./assets/tour/" + step.value + "-" + theme + ".webp";
  shot.href = url;
  screenshot.style.transformOrigin = step.dataset.focus;
  screenshot.src = url;
  screenshot.alt = step.label + " in " + theme + " mode";
  caption.textContent = step.dataset.note;
  tour.querySelector(".count").textContent = step.index + 1 + " / " + steps.length;
  dialog.querySelector("strong").textContent = step.label;
  dialog.querySelector("a").href = url;
  if (dialog.open) enlarge();
}

function setPlaying(playing) {
  window.clearTimeout(timer);
  timer = undefined;
  tour.classList.toggle("playing", playing);
  play.setAttribute("aria-label", playing ? "Pause tour" : "Play tour");
  play.querySelector("use").setAttribute("href", playing ? "#pause-icon" : "#play-icon");
  caption.setAttribute("aria-live", playing ? "off" : "polite");
  for (const animation of progress.getAnimations()) animation.cancel();
  zoom?.cancel();
  if (!playing) return;
  if (!reducedMotion.matches) {
    progress.animate([{ scale: "0 1" }, { scale: "1 1" }], duration);
    // Keeps the 2880px captures close to their own resolution on a 2x display.
    const scale = shot.clientWidth < 550 ? 2.25 : Math.min(1.65, 1575 / shot.clientWidth);
    zoom = screenshot.animate(
      [
        { transform: "scale(1)", offset: 0.18, easing: "ease-in-out" },
        { transform: "scale(" + scale + ")", offset: 0.34 },
        { transform: "scale(" + scale + ")", offset: 0.84, easing: "ease-in-out" },
        { transform: "scale(1)" },
      ],
      duration,
    );
  }
  timer = window.setTimeout(() => {
    if (picker.selectedIndex === steps.length - 1) {
      setPlaying(false);
    } else {
      show(picker.selectedIndex + 1);
      setPlaying(true);
    }
  }, duration);
}

function jump(index) {
  setPlaying(false);
  show(index);
}

function enlarge() {
  const image = dialog.querySelector("img");
  image.src = screenshot.src;
  image.alt = screenshot.alt;
  if (!dialog.open) dialog.showModal();
  const viewport = image.parentElement;
  const [x, y] = steps[picker.selectedIndex].dataset.focus.split(" ").map(parseFloat);
  viewport.scrollLeft = ((viewport.scrollWidth - viewport.clientWidth) * x) / 100;
  viewport.scrollTop = ((viewport.scrollHeight - viewport.clientHeight) * y) / 100;
}

screenshot.addEventListener("load", () => {
  if (!reducedMotion.matches) {
    screenshot.animate([{ opacity: 0.45 }, { opacity: 1 }], { duration: 300 });
  }
});
picker.addEventListener("change", () => jump(picker.selectedIndex));
tour.querySelector(".prev").addEventListener("click", () => jump(picker.selectedIndex - 1));
tour.querySelector(".next").addEventListener("click", () => jump(picker.selectedIndex + 1));
for (const button of themes) {
  button.addEventListener("click", () => {
    theme = button.dataset.theme;
    show(picker.selectedIndex);
    if (timer) setPlaying(true);
  });
}
play.addEventListener("click", () => {
  if (!timer && picker.selectedIndex === steps.length - 1) show(0);
  setPlaying(!timer);
});
const watch = document.querySelector(".watch");
const trailer = document.getElementById("trailer");
const video = trailer.querySelector("video");

function openTrailer() {
  setPlaying(false);
  trailer.showModal();
  video.poster = "./assets/trailer-poster.webp";
  video.src = watch.href;
}
watch.addEventListener("click", (event) => {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  openTrailer();
  video.play().catch(() => {
    if (trailer.open) video.focus();
  });
});
function checkTrailerLink() {
  if (location.hash === "#trailer" && !trailer.open) openTrailer();
}
window.addEventListener("hashchange", checkTrailerLink);
checkTrailerLink();
trailer.addEventListener("close", () => {
  video.pause();
  video.removeAttribute("src");
  video.load();
  if (location.hash === "#trailer")
    history.replaceState(null, "", location.pathname + location.search);
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) setPlaying(false);
});
new IntersectionObserver(([entry]) => {
  if (!entry.isIntersecting) setPlaying(false);
}).observe(tour);
shot.addEventListener("click", (event) => {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  setPlaying(false);
  enlarge();
});
for (const modal of [dialog, trailer]) {
  modal.querySelector("button").addEventListener("click", () => modal.close());
  modal.addEventListener("click", (event) => {
    if (event.target === modal) modal.close();
  });
}
for (const container of [dialog, tour]) {
  container.addEventListener("keydown", (event) => {
    if (event.target === picker || event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const followStep = chapters.contains(event.target);
    jump(picker.selectedIndex + (event.key === "ArrowRight" ? 1 : -1));
    if (followStep) chapters.querySelector('[aria-current="step"]').focus();
  });
}
show(0);
for (const control of tour.querySelectorAll(".theme, .tour-nav, .transport")) {
  control.hidden = false;
}

const revealSteps = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    entry.target.classList.add("revealed");
    revealSteps.unobserve(entry.target);
  }
});
for (const step of document.querySelectorAll(".steps li")) revealSteps.observe(step);

for (const snippet of document.querySelectorAll(".snippet")) {
  const copy = document.createElement("button");
  copy.textContent = "Copy";
  copy.setAttribute("aria-live", "polite");
  const code = snippet.querySelector("code");
  copy.addEventListener("click", async () => {
    copy.disabled = true;
    try {
      await navigator.clipboard.writeText(code.textContent);
      copy.textContent = "Copied";
    } catch {
      window.getSelection().selectAllChildren(code);
      copy.textContent = "Selected";
    }
    window.setTimeout(() => {
      copy.textContent = "Copy";
      copy.disabled = false;
    }, 1600);
  });
  snippet.append(copy);
}
