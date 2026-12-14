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
  calendarSelectionLabel.textContent = count ? "已选 " + count + " 天" : "勾选有记录的日期可批量删除";
  calendarDelete.disabled = count === 0 || calendarLoading || calendarDeleting;
  calendarClear.hidden = count === 0 || calendarDeleting;
}

function blankCalendarCell() {
  const cell = document.createElement("div");
  cell.className = "calendar-cell is-blank";
  cell.setAttribute("aria-hidden", "true");
  return cell;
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
  open.append(dayNumber);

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
    open.append(amount);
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
  cell.append(open);

  if (entries.length && !future) {
    const wrap = document.createElement("label");
    wrap.className = "calendar-check";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = calendarSelection.has(day);
    checkbox.setAttribute("aria-label", "选择" + formatDayLabel(day) + "，用于批量删除");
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

function renderCalendar() {
  updateCalendarMonthControls();

  const [year, month] = calendarMonth.split("-").map(Number);
  const byDay = new Map();
  for (const entry of calendarEntries) {
    if (!byDay.has(entry.day)) byDay.set(entry.day, []);
    byDay.get(entry.day).push(entry);
  }

  const leading = (new Date(year, month - 1, 1).getDay() + 6) % 7;
  const daysInMonth = new Date(year, month, 0).getDate();
  const currentToday = today();
  const cells = [];
  for (let index = 0; index < leading; index++) cells.push(blankCalendarCell());
  for (let dayNumber = 1; dayNumber <= daysInMonth; dayNumber++) {
    const day = calendarMonth + "-" + String(dayNumber).padStart(2, "0");
    const entries = byDay.get(day) ?? [];
    const target = entries.length ? calendarTargets[day]?.calories ?? null : null;
    cells.push(makeCalendarCell(day, entries, target, currentToday));
  }
  while (cells.length % 7) cells.push(blankCalendarCell());
  calendarGrid.replaceChildren(...cells);
  calendarGrid.setAttribute("aria-busy", String(calendarLoading));
  updateCalendarSelection();
}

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
});

updateCalendarMonthControls();
updateCalendarSelection();
