"use strict";

const themeRoot = document.documentElement;
const themeToggle = document.getElementById("theme-toggle");
const themeLabel = document.getElementById("theme-label");
const themeFeedback = document.getElementById("theme-feedback");
let persistedTheme = themeRoot.dataset.theme;
let themeWrites = Promise.resolve();

function applyTheme(theme) {
  const apple = theme === "apple";
  const changed = themeRoot.dataset.theme !== theme;
  themeRoot.dataset.theme = theme;
  themeToggle.setAttribute("aria-pressed", String(apple));
  themeLabel.textContent = apple ? "Apple" : "经典";
  document.querySelector('meta[name="theme-color"]').content = apple ? "#f4f5f8" : "#f6f8f5";
  if (changed) document.dispatchEvent(new Event("nutrition-theme-change"));
}

function enableTheme(theme) {
  persistedTheme = theme === "apple" ? "apple" : "classic";
  applyTheme(persistedTheme);
  themeToggle.disabled = false;
}

themeToggle.addEventListener("click", () => {
  const requestedTheme = themeRoot.dataset.theme === "apple" ? "classic" : "apple";
  applyTheme(requestedTheme);
  themeFeedback.textContent = "";
  themeWrites = themeWrites.then(async () => {
    if (requestedTheme !== themeRoot.dataset.theme || requestedTheme === persistedTheme) return;
    try {
      const response = await api("/theme", { method: "PUT", body: { theme: requestedTheme } });
      persistedTheme = response.theme;
    } catch (error) {
      if (requestedTheme === themeRoot.dataset.theme) {
        applyTheme(persistedTheme);
        themeFeedback.textContent = "主题偏好保存失败。" + error.message;
      }
    }
  });
});

function chartColors() {
  const style = getComputedStyle(themeRoot);
  return Object.fromEntries(["grid", "text", "line", "bar", "goal"].map(name =>
    [name, style.getPropertyValue("--chart-" + name).trim()]
  ));
}
