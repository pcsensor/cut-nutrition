"use strict";

const intakeForm = $("intake-form");
const intakeDate = $("intake-date");
const intakeRange = $("intake-range");
const intakeMetric = $("intake-metric");
const intakeMeals = { breakfast: "早餐", lunch: "午餐", dinner: "晚餐", snack: "加餐" };
const nutrientFields = {
  calories: { label: "热量", unit: "kcal" },
  protein: { label: "蛋白质", unit: "g" },
  carb: { label: "碳水", unit: "g" },
  fat: { label: "脂肪", unit: "g" }
};
const nutrientKeys = Object.keys(nutrientFields);
let intakeEntries = [];
let loadedSelection = "";
let activeRequest;
let savingEntry = false;
let editingId = null;
let pendingAddition = null;

intakeDate.max = intakeDate.value = today();

function intakeGoals() {
  const result = Nutrition.calculate(state.profile);
  if (state.isExample || resultWarning(state.profile, result)) return null;
  return {
    calories: Math.round(result.target),
    protein: Math.round(result.protein * 10) / 10,
    carb: Math.round(result.carb * 10) / 10,
    fat: Math.round(result.fat * 10) / 10
  };
}

function intakeValue(value, key) {
  return grams(value) + " " + nutrientFields[key].unit;
}

function totalIntake(entries) {
  const totals = { calories: 0, protein: 0, carb: 0, fat: 0 };
  for (const entry of entries) {
    for (const key of nutrientKeys) totals[key] += Math.round(entry[key] * 10);
  }
  for (const key of nutrientKeys) totals[key] /= 10;
  return totals;
}

function macroEnergyShares(totals) {
  const energy = [totals.protein * 4, totals.carb * 4, totals.fat * 9];
  const sum = energy.reduce((total, value) => total + value, 0);
  if (!(sum > 0)) return null;
  const exact = energy.map(value => value / sum * 100);
  const shares = exact.map(value => Math.floor(value));
  const order = exact
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  const missing = 100 - shares.reduce((total, value) => total + value, 0);
  for (const { index } of order.slice(0, missing)) shares[index] += 1;
  return { shares, energy };
}

function shareLabel(result) {
  return result
    ? "蛋白 " + result.shares[0] + "% · 碳水 " + result.shares[1] + "% · 脂肪 " + result.shares[2] + "%"
    : "—";
}

function currentMealEntries() {
  return intakeEntries.filter(entry => entry.day === intakeDate.value);
}

function selectionKey() {
  return intakeDate.value + "/" + intakeRange.value;
}

function setEntryControls() {
  const unavailable = savingEntry || loadedSelection !== selectionKey();
  for (const element of intakeForm.elements) element.disabled = unavailable;
  intakeForm.elements.meal.disabled = unavailable || editingId !== null;
  for (const button of $("intake-rows").querySelectorAll("button")) button.disabled = unavailable;
  intakeDate.disabled = intakeRange.disabled = savingEntry;
}

function renderEntryForm() {
  const meal = intakeForm.elements.meal.value;
  $("intake-form-title").textContent = (editingId === null ? "追加" : "编辑") + intakeMeals[meal];
  $("intake-save").textContent = editingId === null ? "追加记录" : "保存修改";
  $("intake-cancel").hidden = editingId === null;
  setEntryControls();
}

function beginEntry(meal, item = null, focus = false) {
  editingId = item?.id ?? null;
  intakeForm.elements.meal.value = meal;
  for (const key of nutrientKeys) intakeForm.elements[key].value = item ? item[key] : "";
  renderEntryForm();
  if (focus) {
    feedback("intake-feedback");
    intakeForm.elements.calories.focus();
  }
}

function renderIntakeSummary(entries, totals, goals) {
  $("intake-summary").replaceChildren(...nutrientKeys.map(key => {
    const card = document.createElement("article");
    card.className = "card summary-card";
    card.innerHTML = '<h2></h2><p class="summary-value"><strong></strong><span></span></p>'
      + '<p class="summary-goal"></p><p class="summary-difference"></p>';
    card.querySelector("h2").textContent = nutrientFields[key].label;
    card.querySelector("strong").textContent = entries.length ? grams(totals[key]) : "—";
    card.querySelector(".summary-value span").textContent = nutrientFields[key].unit;
    card.querySelector(".summary-goal").textContent = goals ? "目标 " + intakeValue(goals[key], key) : "目标待设定";
    const diff = card.querySelector(".summary-difference");
    if (entries.length && goals) {
      const difference = Math.round((totals[key] - goals[key]) * 10) / 10;
      diff.textContent = difference > 0 ? "超出 " + intakeValue(difference, key)
        : difference < 0 ? "还差 " + intakeValue(-difference, key) : "达到目标";
      diff.toggleAttribute("data-over", difference > 0);
    }
    return card;
  }));
  const note = $("intake-goal-note");
  if (goals) {
    note.textContent = "各日期均与计算器当前保存的目标比较。";
  } else {
    const link = document.createElement("a");
    link.href = "#calculator";
    link.textContent = "去计算器设置每日目标";
    note.replaceChildren(link, "，保存后即可查看差值。");
  }
}

function renderIntakeShares(totals) {
  const result = macroEnergyShares(totals);
  ["protein", "carb", "fat"].forEach((key, index) => {
    $("intake-" + key + "-share").textContent = result ? result.shares[index] + "%" : "—";
    $("intake-" + key + "-energy").textContent = result
      ? number(Math.round(result.energy[index])) + " kcal" : "";
    $("intake-" + key + "-segment").style.width = result ? result.shares[index] + "%" : "0%";
  });
  $("intake-macro-bar").setAttribute("aria-label", result
    ? "蛋白质 " + result.shares[0] + "%，碳水 " + result.shares[1] + "%，脂肪 " + result.shares[2] + "%"
    : "当天还没有可折算的营养记录");
}

function intakeButton(label, accessibleName, action) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.setAttribute("aria-label", accessibleName);
  button.addEventListener("click", action);
  return button;
}

function intakeActions(...buttons) {
  const actions = document.createElement("div");
  actions.className = "history-actions";
  actions.append(...buttons);
  return actions;
}

function renderIntakeRows(entries, totals) {
  const hasData = loadedSelection === selectionKey();
  $("intake-count").textContent = !hasData ? "—"
    : entries.length ? "已记录 " + entries.length + " 笔" : "这一天还没有记录。";
  $("intake-table-wrap").hidden = !hasData;
  const rows = [];
  if (hasData) {
    for (const [meal, name] of Object.entries(intakeMeals)) {
      const items = entries.filter(value => value.meal === meal).sort((a, b) => a.id - b.id);
      const subtotal = totalIntake(items);
      const add = intakeButton("＋ 追加", "追加" + name, () => beginEntry(meal, null, true));
      add.className = "append-intake";
      add.id = "append-" + meal;
      const mealRow = makeRow([name, ...nutrientKeys.map(key =>
        items.length ? intakeValue(subtotal[key], key) : "—"), intakeActions(add)]);
      mealRow.className = "intake-meal-row";
      rows.push(mealRow);
      items.forEach((item, index) => {
        const label = "第 " + (index + 1) + " 笔";
        const edit = intakeButton("编辑", "编辑" + name + label, () => beginEntry(meal, item, true));
        const remove = intakeButton("删除", "删除" + name + label, () => {
          if (window.confirm("删除" + name + "的第 " + (index + 1) + " 笔记录？")) {
            saveIntake({ path: "/intake/entries/" + item.id, method: "DELETE", item });
          }
        });
        remove.className = "delete";
        const row = makeRow([label, ...nutrientKeys.map(key => intakeValue(item[key], key)), intakeActions(edit, remove)]);
        row.className = "intake-entry-row";
        rows.push(row);
      });
    }
  }
  $("intake-rows").replaceChildren(...rows);
  $("intake-total-row").replaceChildren(...(entries.length
    ? [makeRow(["全天合计", ...nutrientKeys.map(key => intakeValue(totals[key], key)), ""])] : []));
  setEntryControls();
}

function intakeDays() {
  const day = new Date(intakeDate.value + "T00:00:00Z");
  if (!Number.isFinite(day.getTime())) return [];
  const range = Number(intakeRange.value);
  const entriesByDay = new Map();
  for (const entry of intakeEntries) {
    if (!entriesByDay.has(entry.day)) entriesByDay.set(entry.day, []);
    entriesByDay.get(entry.day).push(entry);
  }
  day.setUTCDate(day.getUTCDate() - range + 1);
  return Array.from({ length: range }, () => {
    const date = day.toISOString().slice(0, 10);
    const entries = entriesByDay.get(date);
    day.setUTCDate(day.getUTCDate() + 1);
    return { date, totals: entries ? totalIntake(entries) : null };
  });
}

function drawIntakeChart(days, key, goal) {
  const canvas = $("intake-chart");
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return;
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const context = canvas.getContext("2d");
  const colors = chartColors();
  context.scale(scale, scale);
  context.font = "12px system-ui";
  const maxInput = Math.max(1, goal ?? 0, ...days.map(day => day.totals?.[key] ?? 0));
  const magnitude = 10 ** Math.floor(Math.log10(maxInput));
  const max = Math.ceil(maxInput * 1.08 / (magnitude / 2)) * (magnitude / 2);
  const left = Math.ceil(context.measureText(grams(max)).width) + 10;
  const top = 16;
  const bottom = height - 28;
  const right = width - 6;
  const slot = (right - left) / days.length;
  const barWidth = Math.max(1, Math.min(29, slot * .62));
  const y = value => bottom - value / max * (bottom - top);

  for (let tick = 0; tick <= 4; tick++) {
    const value = max * tick / 4;
    const height = y(value);
    context.strokeStyle = colors.grid;
    context.beginPath();
    context.moveTo(left, height);
    context.lineTo(right, height);
    context.stroke();
    context.fillStyle = colors.text;
    context.textBaseline = "middle";
    context.fillText(grams(value), 0, height);
  }

  days.forEach((day, index) => {
    if (!day.totals) return;
    const value = day.totals[key];
    const middle = left + (index + .5) * slot;
    const chartTop = Math.min(bottom - 2, y(value));
    context.fillStyle = colors.bar;
    context.fillRect(middle - barWidth / 2, chartTop, barWidth, bottom - chartTop);
  });

  if (goal !== null) {
    context.strokeStyle = colors.goal;
    context.lineWidth = 1.75;
    context.setLineDash([5, 4]);
    context.beginPath();
    context.moveTo(left, y(goal));
    context.lineTo(right, y(goal));
    context.stroke();
    context.setLineDash([]);
  }

  const maximumLabels = Math.max(2, Math.floor((right - left) / 45));
  const spacing = Math.max(1, Math.ceil((days.length - 1) / (maximumLabels - 1)));
  context.fillStyle = colors.text;
  context.textBaseline = "alphabetic";
  days.forEach((day, index) => {
    const last = index === days.length - 1;
    if (!last && index !== 0 && (index % spacing !== 0 || (days.length - index - 1) * slot < 35)) return;
    const alignment = index === 0 ? "left" : last ? "right" : "center";
    const center = index === 0 ? left : last ? right : left + (index + .5) * slot;
    context.textAlign = alignment;
    context.fillText(day.date.slice(5), center, height - 7);
  });
}

function renderIntakeTrend() {
  const hasRecords = intakeEntries.length > 0;
  const key = intakeMetric.value;
  const goal = intakeGoals()?.[key] ?? null;
  $("intake-chart-frame").hidden = !hasRecords;
  $("intake-trend-empty").hidden = hasRecords || loadedSelection !== selectionKey();
  $("intake-trend-details").hidden = !hasRecords;
  $("intake-goal-legend").hidden = goal === null;
  if (!hasRecords) return;
  const days = intakeDays();
  const trend = $("intake-chart");
  trend.setAttribute("aria-label", "最近 " + days.length + " 天的" + nutrientFields[key].label
    + "摄入趋势" + (goal === null ? "" : "，当前目标 " + intakeValue(goal, key)));
  $("intake-trend-rows").replaceChildren(...days.slice().reverse().map(({ date, totals }) => {
    const difference = totals && goal !== null ? Math.round((totals[key] - goal) * 10) / 10 : null;
    const label = difference === null ? "—" : (difference > 0 ? "+" : "") + intakeValue(difference, key);
    return makeRow([date, totals ? intakeValue(totals[key], key) : "未记录",
      goal === null ? "—" : intakeValue(goal, key), label, shareLabel(totals && macroEnergyShares(totals))]);
  }));
  drawIntakeChart(days, key, goal);
}

function renderIntake() {
  const entries = currentMealEntries();
  const totals = totalIntake(entries);
  renderIntakeSummary(entries, totals, intakeGoals());
  renderIntakeShares(totals);
  renderIntakeRows(entries, totals);
  renderIntakeTrend();
}

async function loadIntake({ resetForm = false } = {}) {
  activeRequest?.abort();
  const controller = new AbortController();
  activeRequest = controller;
  const key = selectionKey();
  const day = intakeDate.value;
  const days = intakeRange.value;
  const status = $("intake-load-status");
  intakeEntries = [];
  loadedSelection = "";
  if (resetForm) beginEntry(intakeForm.elements.meal.value);
  renderIntake();
  status.hidden = false;
  status.textContent = "正在读取记录…";
  try {
    const query = new URLSearchParams({ date: day, days });
    const data = await api("/intake?" + query, { signal: controller.signal });
    if (controller.signal.aborted) return false;
    intakeEntries = data.entries;
    loadedSelection = key;
    status.hidden = true;
    renderIntake();
    return true;
  } catch (error) {
    if (controller.signal.aborted) return false;
    status.textContent = error.message + " ";
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "button subtle";
    retry.textContent = "重试";
    retry.addEventListener("click", () => loadIntake({ resetForm: true }));
    status.append(retry);
    return false;
  }
}

function openIntakeDay(day) {
  if (!validDate(day) || day > today()) return;
  intakeDate.max = today();
  intakeDate.value = day;
  if (location.hash === "#intake") loadIntake({ resetForm: true });
  else location.hash = "#intake";
}

function forgetIntakeDays(days) {
  const removed = intakeEntries.filter(entry => days.has(entry.day));
  activeRequest?.abort();
  activeRequest = undefined;
  loadedSelection = "";
  intakeEntries = intakeEntries.filter(entry => !days.has(entry.day));
  if (editingId !== null && removed.some(entry => entry.id === editingId)) {
    beginEntry(intakeForm.elements.meal.value);
  }
}

async function saveIntake({ path, method, body, item }) {
  if (savingEntry || loadedSelection !== selectionKey()) return;
  savingEntry = true;
  setEntryControls();
  feedback("intake-feedback", method === "DELETE" ? "正在删除…" : "正在保存…");
  let focusTarget;
  try {
    const data = await api(path, { method, body });
    if (method === "DELETE") {
      intakeEntries = intakeEntries.filter(entry => entry.id !== item.id);
      if (editingId === item.id) beginEntry(item.meal);
      focusTarget = "append-" + item.meal;
    } else {
      const entry = data.entry;
      intakeEntries = intakeEntries.filter(previous => previous.id !== entry.id);
      intakeEntries.push(entry);
      if (method === "POST") pendingAddition = null;
      beginEntry(entry.meal);
    }
    renderIntake();
    const message = { POST: "已追加一笔记录。", PUT: "已保存这笔修改。", DELETE: "已删除这笔记录。" };
    feedback("intake-feedback", message[method]);
  } catch (error) {
    feedback("intake-feedback", error.message, true);
  } finally {
    savingEntry = false;
    setEntryControls();
    if (focusTarget && !$("intake-view").hidden) $(focusTarget)?.focus();
  }
}

intakeForm.addEventListener("submit", event => {
  event.preventDefault();
  if (savingEntry || loadedSelection !== selectionKey()) return;
  const body = Object.fromEntries(nutrientKeys.map(key => [key, intakeForm.elements[key].valueAsNumber]));
  if (editingId !== null) {
    saveIntake({ path: "/intake/entries/" + editingId, method: "PUT", body });
    return;
  }
  const path = "/intake/" + intakeDate.value + "/" + intakeForm.elements.meal.value;
  const signature = path + ":" + JSON.stringify(body);
  if (pendingAddition?.signature !== signature) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    const requestId = Array.from(bytes, value => value.toString(16).padStart(2, "0")).join("");
    pendingAddition = { signature, requestId };
  }
  saveIntake({ path, method: "POST", body: { ...body, request_id: pendingAddition.requestId } });
});

intakeForm.elements.meal.addEventListener("change", () => {
  renderEntryForm();
  feedback("intake-feedback");
});
$("intake-cancel").addEventListener("click", () => beginEntry(intakeForm.elements.meal.value, null, true));
intakeDate.addEventListener("change", () => {
  if (!intakeDate.reportValidity()) {
    activeRequest?.abort();
    $("intake-load-status").hidden = true;
    loadedSelection = "";
    intakeEntries = [];
    beginEntry(intakeForm.elements.meal.value);
    renderIntake();
    return;
  }
  feedback("intake-feedback");
  loadIntake({ resetForm: true });
});
intakeRange.addEventListener("change", () => {
  if (intakeDate.reportValidity()) loadIntake();
});
intakeMetric.addEventListener("change", renderIntakeTrend);

document.addEventListener("nutrition-route", event => {
  if (event.detail === "intake") {
    if (loadedSelection === selectionKey()) renderIntake();
    else if (intakeDate.validity.valid) loadIntake({ resetForm: true });
  }
});
document.addEventListener("nutrition-goal-change", () => {
  if (loadedSelection) renderIntake();
});
function refreshIntakeChart() {
  if (intakeEntries.length && !$("intake-view").hidden) {
    drawIntakeChart(intakeDays(), intakeMetric.value, intakeGoals()?.[intakeMetric.value] ?? null);
  }
}
window.addEventListener("resize", refreshIntakeChart);
document.addEventListener("nutrition-theme-change", refreshIntakeChart);
