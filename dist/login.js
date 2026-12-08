"use strict";

const form = document.getElementById("login-form");
const message = document.getElementById("login-feedback");
form.addEventListener("submit", async event => {
  event.preventDefault();
  const submit = form.querySelector("button");
  submit.disabled = true;
  message.textContent = "";
  try {
    const body = Object.fromEntries(new FormData(form));
    await api("/login", { method: "POST", body, login: true });
    location.reload();
  } catch (error) {
    message.textContent = error.message;
    message.setAttribute("data-error", "");
    submit.disabled = false;
  }
});
window.addEventListener("pageshow", event => {
  if (event.persisted) location.reload();
});
