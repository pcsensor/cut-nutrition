"use strict";

const calendarGrid = $("calendar-grid");
const calendarMonthLabel = $("calendar-month");
const calendarPrev = $("calendar-prev");
const calendarNext = $("calendar-next");
const calendarStatus = $("calendar-status");
const calendarFeedback = $("calendar-feedback");
const calendarSelectionLabel = $("calendar-selection");
const calendarDelete = $("calendar-delete");
const calendarClear = $("calendar-clear");
const calendarExport = $("calendar-export");

let calendarMonth = monthKey(new Date());
let calendarEntries = [];
let calendarTargets = {};
let calendarLoading = false;
let calendarRequest;
let calendarSelection = new Set();
let calendarDeleting = false;

function monthKey(date) {
  return date.getFullYear() + "-" + String(date.getMonth() + 1).padStart(2, "0");
}

function formatMonthLabel(key) {
  const [year, month] = key.split("-");
  return year + "年" + Number(month) + "月";
}

function formatDayLabel(day) {
  return Number(day.slice(5, 7)) + "月" + Number(day.slice(8, 10)) + "日";
}

function updateCalendarMonthControls() {
  calendarMonthLabel.textContent = formatMonthLabel(calendarMonth);
  calendarNext.disabled = calendarMonth >= monthKey(new Date());
  calendarPrev.disabled = calendarMonth <= "1900-01";
}

function updateCalendarSelection() {
  const count = calendarSelection.size;
  calendarSelectionLabel.textContent = count ? "已选 " + count + " 天" : "勾选日期可导出或删除";
  calendarExport.textContent = count ? "导出所选 CSV" : "导出整月 CSV";
  calendarExport.disabled = calendarLoading || calendarDeleting || !calendarStatus.hidden;
  $("calendar-range").disabled = calendarDeleting;
  calendarDelete.disabled = count === 0 || calendarLoading || calendarDeleting;
  calendarClear.hidden = count === 0 || calendarDeleting;
}

function blankCalendarCell() {
  const cell = document.createElement("div");
  cell.className = "calendar-cell is-blank";
  cell.setAttribute("aria-hidden", "true");
  return cell;
}

const calendarMenu = $("calendar-menu");

function makeFoodPreview(day, entries) {
  const meals = Object.entries(intakeMeals).map(([meal, label]) => ({
    label, items: entries.filter(entry => entry.meal === meal)
  })).filter(group => group.items.length);
  const names = meals.flatMap(({ label, items }) =>
    items.map(entry => entry.name || label + "（未命名）"));

  const preview = document.createElement("button");
  preview.type = "button";
  preview.className = "calendar-food";
  preview.setAttribute("aria-haspopup", "dialog");
  preview.setAttribute("aria-label", formatDayLabel(day) + "，查看全部 " + entries.length + " 笔饮食记录");
  const summary = document.createElement("span");
  summary.textContent = names.join("、\u200b");
  preview.append(summary);
  summary.id = "calendar-food-" + day;
  preview.setAttribute("aria-describedby", summary.id);
  preview.addEventListener("click", () => {
    $("calendar-menu-title").textContent = formatDayLabel(day) + " · " + entries.length + " 笔记录";
    const list = $("calendar-menu-list");
    list.replaceChildren();
    for (const { label, items } of meals) {
      const heading = document.createElement("h3");
      heading.textContent = label;
      const foods = document.createElement("ul");
      items.forEach((entry, index) => {
        const row = document.createElement("li");
        const name = document.createElement("span");
        name.textContent = entry.name || "第 " + (index + 1) + " 笔（未命名）";
        const energy = document.createElement("span");
        energy.textContent = number(entry.calories) + " kcal";
        row.append(name, energy);
        foods.append(row);
      });
      list.append(heading, foods);
    }
    $("calendar-menu-edit").onclick = () => {
      calendarMenu.close();
      openIntakeDay(day);
    };
    calendarMenu.showModal();
    list.scrollTop = 0;
  });
  return preview;
}

function makeCalendarCell(day, entries, target, currentToday) {
  const future = day > currentToday;
  const actual = entries.length ? totalIntake(entries).calories : null;
  const percent = actual !== null && target ? Math.round(actual / target * 100) : null;

  const cell = document.createElement("div");
  cell.className = "calendar-cell";
  if (future) cell.classList.add("is-future");
  if (day === currentToday) cell.classList.add("is-today");
  if (entries.length) cell.classList.add("has-data");
  cell.classList.toggle("is-selected", calendarSelection.has(day));

  const open = document.createElement("button");
  open.type = "button";
  open.className = "calendar-day";
  open.disabled = future;

  const dayNumber = document.createElement("span");
  dayNumber.className = "calendar-number";
  dayNumber.textContent = String(Number(day.slice(8)));
  const weekday = document.createElement("span");
  weekday.className = "calendar-weekday";
  weekday.textContent = "周" + "日一二三四五六"[new Date(day).getUTCDay()];
  dayNumber.append(weekday);
  open.append(dayNumber);
  cell.append(open);

  if (entries.length) {
    const amount = document.createElement("span");
    amount.className = "calendar-kcal";
    const strong = document.createElement("strong");
    strong.textContent = number(actual);
    amount.append(strong);
    if (target !== null) {
      const targetPart = document.createElement("span");
      targetPart.className = "calendar-target";
      targetPart.textContent = " / " + number(target);
      amount.append(targetPart);
    }
    const unit = document.createElement("span");
    unit.className = "calendar-unit";
    unit.textContent = " kcal";
    amount.append(unit);
    cell.append(makeFoodPreview(day, entries), amount);
  }

  const share = document.createElement("span");
  share.className = "calendar-percent";
  if (percent !== null) {
    share.textContent = percent + "%";
    if (percent > 100) share.dataset.over = "";
  } else {
    share.textContent = actual === null ? "未记录" : "—";
    share.dataset.empty = "";
  }
  open.append(share);

  const label = [formatDayLabel(day)];
  if (future) {
    label.push("未来日期");
  } else {
    label.push(actual === null ? "未记录" : "摄入 " + number(actual) + " 千卡");
    if (percent !== null) {
      label.push("目标 " + number(target) + " 千卡");
      label.push("实际 " + percent + "%");
    }
    label.push("点击查看当天记录");
  }
  open.setAttribute("aria-label", label.join("，"));
  open.addEventListener("click", () => openIntakeDay(day));

  if (entries.length && !future) {
    const wrap = document.createElement("label");
    wrap.className = "calendar-check";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = calendarSelection.has(day);
    checkbox.setAttribute("aria-label", "选择" + formatDayLabel(day) + "，用于导出或删除");
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) calendarSelection.add(day);
      else calendarSelection.delete(day);
      cell.classList.toggle("is-selected", checkbox.checked);
      updateCalendarSelection();
    });
    wrap.append(checkbox);
    cell.append(wrap);
  }
  return cell;
}

function monthEnd() {
  const [year, month] = calendarMonth.split("-").map(Number);
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

function calendarDays(start = calendarMonth + "-01", end = monthEnd(), entries = calendarEntries, targets = calendarTargets) {
  const byDay = new Map();
  for (const entry of entries) {
    if (!byDay.has(entry.day)) byDay.set(entry.day, []);
    byDay.get(entry.day).push(entry);
  }
  const days = [];
  const cursor = new Date(start);
  const last = new Date(end);
  while (cursor <= last) {
    const day = cursor.toISOString().slice(0, 10);
    days.push({ day, entries: byDay.get(day) ?? [], goals: targets[day] });
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return days;
}

$("calendar-range").addEventListener("click", () => {
  const last = monthEnd();
  openRangeExport("饮食日历", calendarMonth + "-01", last > today() ? today() : last, async (start, end, signal) => {
    const query = new URLSearchParams({ start, end });
    const data = await api("/calendar?" + query, { signal });
    return calendarCsv(calendarDays(start, end, data.entries, data.targets));
  });
});

function renderCalendar() {
  updateCalendarMonthControls();
  const [year, month] = calendarMonth.split("-").map(Number);
  const leading = (new Date(year, month - 1, 1).getDay() + 6) % 7;
  const currentToday = today();
  const cells = [];
  for (let index = 0; index < leading; index++) cells.push(blankCalendarCell());
  for (const { day, entries, goals } of calendarDays()) {
    const target = entries.length ? goals?.calories ?? null : null;
    cells.push(makeCalendarCell(day, entries, target, currentToday));
  }
  while (cells.length % 7) cells.push(blankCalendarCell());
  calendarGrid.replaceChildren(...cells);
  calendarGrid.setAttribute("aria-busy", String(calendarLoading));
  updateCalendarSelection();
}

function calendarCsv(days) {
  const header = ["日期", "记录笔数"];
  for (const key of nutrientKeys) {
    const { label, unit } = nutrientFields[key];
    header.push(`实际${label}(${unit})`, `目标${label}(${unit})`, `${label}差值(实际-目标,${unit})`, `${label}达成率`);
  }
  for (const key of macroKeys) {
    const { label } = nutrientFields[key];
    header.push(`实际${label}供能(kcal)`, `目标${label}供能(kcal)`, `实际${label}供能比`, `目标${label}供能比`);
  }
  header.push("餐次与名称");
  const rows = [header];
  const round = value => Math.round(value * 10) / 10;
  for (const { day, entries, goals } of days) {
    const totals = entries.length ? totalIntake(entries) : null;
    const row = [day, entries.length];
    for (const key of nutrientKeys) {
      const actual = totals?.[key];
      const target = goals?.[key];
      row.push(actual, target, actual != null && target != null ? round(actual - target) : "",
        actual != null && target > 0 ? round(actual / target * 100) + "%" : "");
    }
    const actualShares = totals && macroEnergyShares(totals);
    const targetShares = macroKeys.every(key => goals?.[key] != null) && macroEnergyShares(goals);
    macroKeys.forEach((key, i) => {
      const factor = kcalPerGram[key];
      row.push(totals ? round(totals[key] * factor) : "", goals?.[key] != null ? round(goals[key] * factor) : "",
        actualShares ? actualShares.shares[i] + "%" : "", targetShares ? targetShares.shares[i] + "%" : "");
    });
    // Start the text cell with a fixed meal label so names cannot become spreadsheet formulas.
    row.push(Object.entries(intakeMeals).flatMap(([meal, label]) =>
      entries.filter(entry => entry.meal === meal).map((entry, i) =>
        label + "：" + (entry.name || `第 ${i + 1} 笔`))).join("；"));
    rows.push(row);
  }
  return "\uFEFF" + rows.map(row => row.map(value =>
    '"' + String(value ?? "").replaceAll('"', '""') + '"').join(",")).join("\r\n") + "\r\n";
}

calendarExport.addEventListener("click", () => {
  const currentToday = today();
  const days = calendarDays().filter(({ day }) =>
    day <= currentToday && (!calendarSelection.size || calendarSelection.has(day)));
  const suffix = calendarSelection.size ? "-所选" : "";
  downloadCsv("饮食日历-" + calendarMonth + suffix + ".csv", calendarCsv(days));
});

async function loadCalendar() {
  calendarRequest?.abort();
  const controller = new AbortController();
  calendarRequest = controller;
  calendarLoading = true;
  calendarEntries = [];
  calendarTargets = {};
  calendarSelection.clear();
  calendarStatus.hidden = false;
  calendarStatus.textContent = "正在读取日历…";
  renderCalendar();
  try {
    const data = await api("/calendar?month=" + encodeURIComponent(calendarMonth), { signal: controller.signal });
    if (controller.signal.aborted) return;
    calendarEntries = data.entries;
    calendarTargets = data.targets ?? {};
    calendarLoading = false;
    calendarStatus.hidden = true;
  } catch (error) {
    if (controller.signal.aborted) return;
    calendarLoading = false;
    calendarStatus.textContent = error.message + " ";
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "button subtle";
    retry.textContent = "重试";
    retry.addEventListener("click", loadCalendar);
    calendarStatus.append(retry);
  }
  renderCalendar();
}

function shiftCalendarMonth(delta) {
  const [year, month] = calendarMonth.split("-").map(Number);
  const key = monthKey(new Date(year, month - 1 + delta, 1));
  if (key === calendarMonth || key > monthKey(new Date()) || key < "1900-01") return;
  calendarMonth = key;
  calendarFeedback.textContent = "";
  calendarSelection.clear();
  loadCalendar();
}

calendarPrev.addEventListener("click", () => shiftCalendarMonth(-1));
calendarNext.addEventListener("click", () => shiftCalendarMonth(1));

calendarClear.addEventListener("click", () => {
  calendarSelection.clear();
  calendarFeedback.textContent = "";
  renderCalendar();
});

calendarDelete.addEventListener("click", async () => {
  if (calendarDeleting || !calendarSelection.size) return;
  const days = [...calendarSelection].sort();
  const message = days.length === 1
    ? "删除" + formatDayLabel(days[0]) + "的全部饮食记录？此操作不可恢复。"
    : "删除所选 " + days.length + " 天的全部饮食记录？此操作不可恢复。";
  if (!window.confirm(message)) return;
  calendarDeleting = true;
  updateCalendarSelection();
  feedback("calendar-feedback", "正在删除…");
  try {
    const result = await api("/intake", { method: "DELETE", body: { dates: days } });
    const removed = new Set(days);
    calendarEntries = calendarEntries.filter(entry => !removed.has(entry.day));
    for (const day of removed) delete calendarTargets[day];
    forgetIntakeDays(removed);
    calendarSelection.clear();
    renderCalendar();
    feedback("calendar-feedback", "已删除 " + days.length + " 天共 " + result.deleted + " 笔记录。");
  } catch (error) {
    feedback("calendar-feedback", error.message, true);
  } finally {
    calendarDeleting = false;
    updateCalendarSelection();
  }
});

document.addEventListener("nutrition-route", event => {
  if (event.detail === "calendar") loadCalendar();
  else calendarMenu.close();
});

updateCalendarMonthControls();
updateCalendarSelection();
