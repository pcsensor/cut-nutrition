"use strict";

async function api(path, { method = "GET", body, signal, login = false } = {}) {
  const options = { method, signal, cache: "no-store", credentials: "same-origin" };
  if (method !== "GET") {
    options.headers = { "Content-Type": "application/json", "X-Nutrition-Request": "1" };
    options.body = JSON.stringify(body ?? {});
  }
  let response;
  try {
    response = await fetch("/api" + path, options);
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new Error("无法连接服务器，请检查连接后重试。");
  }
  if (response.status === 401 && !login) {
    const content = document.getElementById("app-content");
    if (content) content.hidden = true;
    location.reload();
    throw new Error("登录状态已失效，请重新登录。");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "操作失败，请稍后重试。");
  return data;
}
