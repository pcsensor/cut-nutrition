"use strict";

const $ = id => document.getElementById(id);
const formatter = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 });
const decimal = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
const number = value => formatter.format(value);
const grams = value => decimal.format(value);
const calculator = $("calculator-form");
const mealForm = $("meal-form");
const weightForm = $("weight-form");
const mealNames = ["早餐", "午餐", "晚餐"];
const mealFields = ["breakfast", "lunch", "dinner"];
const state = { profile: Nutrition.example, isExample: true, meals: [30, 40, 30], weights: {} };

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}

function today() {
  const current = new Date();
  return [current.getFullYear(), current.getMonth() + 1, current.getDate()]
    .map(part => String(part).padStart(2, "0")).join("-");
}

function validWeight(weight) {
  return Number.isFinite(weight) && weight >= 25 && weight <= 500;
}

function feedback(id, message = "", isError = false) {
  const element = $(id);
  element.textContent = message;
  element.toggleAttribute("data-error", isError);
}

function readProfile() {
  const entries = new FormData(calculator);
  const profile = { sex: entries.get("sex") };
  for (const key of ["age", "height", "weight", "activity", "deficit", "protein", "fat"]) {
    profile[key] = Number(entries.get(key));
  }
  return profile;
}

function writeProfile(profile) {
  for (const [key, value] of Object.entries(profile)) calculator.elements[key].value = value;
  updateRanges();
}

function updateRanges() {
  for (const key of ["deficit", "fat"]) {
    const input = $(key);
    const fill = (input.value - input.min) / (input.max - input.min) * 100;
    input.style.setProperty("--fill", fill + "%");
    $(key + "-value").value = input.value + "%";
  }
}

function resultWarning(profile, result) {
  if (result.bmr <= 0 || result.target < 1000) {
    return "这组参数算出的每日热量过低，已暂停生成减脂目标。请核对输入。";
  }
  if (profile.age >= 20 && result.bmi < 18.5) {
    return "当前体重相对身高偏低，已暂停生成减脂目标。";
  }
  if (result.carb < 0) {
    return "蛋白质和脂肪占用的热量已超过目标。请降低蛋白质标准、脂肪占比或热量缺口。";
  }
  return "";
}

function renderCalculator() {
  const result = Nutrition.calculate(state.profile);
  const warning = resultWarning(state.profile, result);
  const prefix = state.isExample ? "示例方案 · " : "";
  $("bmr").textContent = result.bmr > 0 ? number(result.bmr) : "—";
  $("tdee").textContent = result.tdee > 0 ? number(result.tdee) : "—";
  $("calories").textContent = warning ? "—" : number(result.target);
  $("deficit-summary").textContent = warning ? prefix + "请检查当前设置"
    : prefix + state.profile.deficit + "% 热量缺口 · 约少 " + number(result.deficitCalories) + " kcal / 天";
  $("result-notice").hidden = !warning;
  $("result-notice").textContent = warning;
  $("pace-note").textContent = warning ? "" : "体重趋势可参考每周约 0.5%（当前体重约 " + grams(state.profile.weight * .005) + " kg），实际变化会波动。";

  const shares = [
    100 * result.protein * 4 / result.target,
    100 * result.carb * 4 / result.target,
    state.profile.fat
  ];
  ["protein", "carb", "fat"].forEach((key, index) => {
    $(key + "-grams").textContent = warning ? "—" : grams(result[key]) + " g";
    $(key + "-percent").textContent = warning ? "—" : grams(shares[index]) + "%";
  });
  const ring = $("macro-ring");
  ring.classList.toggle("empty", Boolean(warning));
  if (!warning) {
    ring.style.setProperty("--protein-end", shares[0] + "%");
    ring.style.setProperty("--carb-end", (100 - shares[2]) + "%");
  }
  renderMeals();
  document.dispatchEvent(new Event("nutrition-goal-change"));
}

calculator.addEventListener("input", () => {
  updateRanges();
  const draft = readProfile();
  const dirty = Object.keys(state.profile).some(name => draft[name] !== state.profile[name]);
  feedback("form-feedback", dirty ? "参数已修改，点击计算更新结果。" : "");
});

async function updateProfile(profile, isExample, submit) {
  const reset = $("reset");
  const calculate = calculator.querySelector('[type="submit"]');
  const fields = [...calculator.elements].filter(input => input !== calculate);
  reset.disabled = calculate.disabled = true;
  fields.forEach(input => { input.disabled = true; });
  try {
    await api("/profile", { method: "PUT", body: isExample ? { profile: null } : profile });
    state.profile = profile;
    state.isExample = isExample;
    if (isExample) writeProfile(profile);
    renderCalculator();
    feedback("form-feedback", isExample ? "已恢复示例参数。" : "已保存每日目标。");
  } catch (error) {
    feedback("form-feedback", error.message, true);
  } finally {
    reset.disabled = calculate.disabled = false;
    fields.forEach(input => { input.disabled = false; });
    if (submit && document.activeElement === document.body) submit.focus();
  }
}

calculator.addEventListener("submit", event => {
  event.preventDefault();
  const profile = readProfile();
  if (!Nutrition.validProfile(profile)) {
    feedback("form-feedback", "请在允许范围内填写参数。", true);
    return;
  }
  updateProfile(profile, false, event.submitter);
});

$("reset").addEventListener("click", event => updateProfile(Nutrition.example, true, event.currentTarget));

function fillRow(row, values) {
  row.replaceChildren(...values.map(value => {
    const cell = document.createElement("td");
    if (value instanceof Node) cell.append(value);
    else cell.textContent = value;
    return cell;
  }));
  return row;
}

function makeRow(values) {
  return fillRow(document.createElement("tr"), values);
}

function readMealDraft() {
  return mealFields.map(field => mealForm.elements[field].valueAsNumber);
}

function viewMealTotal() {
  const values = readMealDraft();
  const total = values.reduce((sum, amount) => sum + amount, 0);
  $("meal-total").textContent = Number.isFinite(total) ? "比例合计 " + total + "%" : "请填写三个餐次的比例。";
}

function renderMeals() {
  const plan = Nutrition.calculate(state.profile);
  const warning = resultWarning(state.profile, plan);
  $("meal-empty").hidden = !warning;
  $("meal-table-wrap").hidden = Boolean(warning);
  $("meal-baseline").textContent = warning ? "" : "按" + (state.isExample ? "示例" : "当前") + "方案的 " + number(plan.target) + " kcal / 天分配";
  if (warning) return;
  const kcal = Nutrition.distribute(Math.round(plan.target), state.meals);
  const protein = Nutrition.distribute(Math.round(plan.protein * 10), state.meals);
  const carb = Nutrition.distribute(Math.round(plan.carb * 10), state.meals);
  const fat = Nutrition.distribute(Math.round(plan.fat * 10), state.meals);
  $("meal-rows").replaceChildren(...mealNames.map((name, index) => makeRow([
    name, number(kcal[index]) + " kcal", grams(protein[index] / 10) + " g",
    grams(carb[index] / 10) + " g", grams(fat[index] / 10) + " g"
  ])));
}

mealForm.addEventListener("input", () => {
  viewMealTotal();
  feedback("meal-feedback");
});
mealForm.addEventListener("submit", async event => {
  event.preventDefault();
  const draft = readMealDraft();
  if (!Nutrition.validMealRatios(draft)) {
    feedback("meal-feedback", "请调整三个餐次的比例，使合计等于 100%。", true);
    return;
  }
  const controls = [...mealForm.elements];
  controls.forEach(input => { input.disabled = true; });
  try {
    await api("/ratios", { method: "PUT", body: { ratios: draft } });
    state.meals = draft;
    renderMeals();
    feedback("meal-feedback", "已保存餐次分配。");
  } catch (error) {
    feedback("meal-feedback", error.message, true);
  } finally {
    controls.forEach(input => { input.disabled = false; });
  }
});

function sortedWeights() {
  return Object.entries(state.weights).sort(([a], [b]) => a.localeCompare(b));
}

function renderWeights() {
  const records = sortedWeights();
  $("trend-empty").hidden = records.length >= 2;
  $("chart-frame").hidden = records.length < 2;
  $("history-empty").hidden = records.length !== 0;
  $("history-table-wrap").hidden = records.length === 0;
  $("weight-range").disabled = $("export").disabled = records.length === 0;
  const recent = records.slice(-14);
  const latest = recent.at(-1);
  const difference = latest ? Math.round((latest[1] - recent[0][1]) * 10) / 10 : 0;
  $("trend-summary").textContent = latest
    ? "最新 " + grams(latest[1]) + " kg" + (recent.length < 2 ? ""
      : " · 近 " + recent.length + " 次记录变化 " + (difference > 0 ? "+" : "") + grams(difference) + " kg")
    : "还没有体重数据。";
  $("weight-rows").replaceChildren(...records.reverse().map(([date, weight]) => {
    const actions = document.createElement("div");
    actions.className = "history-actions";
    for (const [name, handler] of [
      ["编辑", () => {
        weightForm.elements.date.value = date;
        weightForm.elements.weight.value = weight;
        weightForm.elements.weight.focus();
      }],
      ["删除", async event => {
        if (!window.confirm("删除 " + date + " 的体重记录？")) return;
        const button = event.currentTarget;
        button.disabled = true;
        try {
          await api("/weights/" + date, { method: "DELETE" });
          delete state.weights[date];
          renderWeights();
          weightForm.elements.date.focus();
          feedback("weight-feedback", "已删除该记录。");
        } catch (error) {
          feedback("weight-feedback", error.message, true);
        } finally {
          button.disabled = false;
        }
      }]
    ]) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = name;
      button.setAttribute("aria-label", name + " " + date + " 的记录");
      button.classList.toggle("delete", name === "删除");
      button.addEventListener("click", handler);
      actions.append(button);
    }
    return makeRow([date, grams(weight) + " kg", actions]);
  }));
  drawChart(recent);
}

function drawChart(records) {
  const canvas = $("weight-chart");
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (records.length < 2 || width < 1 || height < 1) return;
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const context = canvas.getContext("2d");
  const colors = chartColors();
  context.scale(scale, scale);
  const left = 48;
  const right = width - 11;
  const top = 16;
  const bottom = height - 29;
  const values = records.map(([, value]) => value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const padding = Math.max(0.5, (max - min) * .15);
  const floor = min - padding;
  const ceiling = max + padding;
  context.font = "12px system-ui";
  context.lineWidth = 1;
  for (let index = 0; index <= 4; index++) {
    const y = top + (bottom - top) * index / 4;
    const value = ceiling - (ceiling - floor) * index / 4;
    context.strokeStyle = colors.grid;
    context.beginPath();
    context.moveTo(left, y);
    context.lineTo(right, y);
    context.stroke();
    context.fillStyle = colors.text;
    context.textBaseline = "middle";
    context.fillText(grams(value), 0, y);
  }

  const start = Date.parse(records[0][0]);
  const end = Date.parse(records.at(-1)[0]);
  const points = records.map(([date, value]) => ({
    x: left + (Date.parse(date) - start) / (end - start) * (right - left),
    y: top + (ceiling - value) / (ceiling - floor) * (bottom - top)
  }));
  context.strokeStyle = colors.line;
  context.lineWidth = 2.5;
  context.beginPath();
  context.moveTo(points[0].x, points[0].y);
  for (const point of points.slice(1)) context.lineTo(point.x, point.y);
  context.stroke();
  for (const point of points) {
    context.fillStyle = colors.line;
    context.beginPath();
    context.arc(point.x, point.y, 3.1, 0, Math.PI * 2);
    context.fill();
  }
  context.fillStyle = colors.text;
  context.textBaseline = "alphabetic";
  context.fillText(records[0][0].slice(5), left, height - 7);
  context.textAlign = "right";
  context.fillText(records.at(-1)[0].slice(5), right, height - 7);
  canvas.setAttribute("aria-label", "体重趋势，" + records[0][0] + " 至 " + records.at(-1)[0] + "，体重范围 " + grams(min) + " 至 " + grams(max) + " 公斤");
}

weightForm.addEventListener("submit", async event => {
  event.preventDefault();
  const date = weightForm.elements.date.value;
  const weight = weightForm.elements.weight.valueAsNumber;
  if (!validDate(date) || date > today() || !validWeight(weight)) {
    feedback("weight-feedback", "请选择今天或更早的日期，并填写有效体重。", true);
    return;
  }
  const updated = Object.hasOwn(state.weights, date);
  const button = weightForm.querySelector("button");
  button.disabled = true;
  try {
    await api("/weights/" + date, { method: "PUT", body: { weight } });
    state.weights[date] = weight;
    renderWeights();
    feedback("weight-feedback", updated ? "已更新当天记录。" : "已保存体重。");
  } catch (error) {
    feedback("weight-feedback", error.message, true);
  } finally {
    button.disabled = false;
  }
});

$("weight-import").addEventListener("click", () => $("weight-import-file").click());
$("weight-import-file").addEventListener("change", async event => {
  const file = event.target.files[0];
  event.target.value = "";
  if (!file) return;
  const upload = $("weight-import");
  upload.disabled = true;
  try {
    if (file.size > 256 * 1024) throw new Error("请选择 256 KB 以内的体重 CSV。");
    const lines = (await file.text()).replace(/^\uFEFF/, "").trim().split(/\r?\n/);
    if (lines.shift() !== "日期,体重（kg）" || !lines.length) {
      throw new Error("请选择由本计算器导出的体重 CSV。");
    }
    const weights = {};
    for (const line of lines) {
      const parts = line.trim().split(",");
      const [date, amount] = parts;
      const weight = Number(amount);
      if (parts.length !== 2 || !validDate(date) || date > today() || !validWeight(weight)) {
        throw new Error("CSV 中有无效的日期或体重。");
      }
      weights[date] = weight;
    }
    const result = await api("/weights/import", { method: "POST", body: { weights } });
    const data = await api("/bootstrap");
    state.weights = data.weights;
    renderWeights();
    feedback("weight-feedback", "已导入 " + result.inserted + " 条体重记录。同日期原有记录予以保留。");
  } catch (error) {
    feedback("weight-feedback", error.message, true);
  } finally {
    upload.disabled = false;
  }
});

function weightCsv(records) {
  return "\uFEFF日期,体重（kg）\r\n" + records.map(([date, weight]) => date + "," + weight).join("\r\n") + "\r\n";
}

$("export").addEventListener("click", () => downloadCsv("weight-records.csv", weightCsv(sortedWeights())));

$("weight-range").addEventListener("click", () => {
  const records = sortedWeights();
  openRangeExport("体重记录", records[0][0], records[records.length - 1][0], (start, end) => {
    const selected = records.filter(([day]) => day >= start && day <= end);
    if (!selected.length) throw new Error("所选日期内没有体重记录，请调整日期。");
    return weightCsv(selected);
  });
});

function openRangeExport(title, first, last, generateCsv) {
  const dialog = $("export-dialog");
  const form = $("export-form");
  const { start, end } = form.elements;
  const submit = form.querySelector('[type="submit"]');
  const controller = new AbortController();
  $("export-title").textContent = "导出" + title;
  start.max = end.max = today();
  start.value = first;
  end.value = last;
  feedback("export-feedback");
  dialog.onclose = () => controller.abort();
  $("export-cancel").onclick = () => dialog.close();
  form.oninput = () => feedback("export-feedback");
  form.onsubmit = async event => {
    event.preventDefault();
    if (start.value > end.value) {
      feedback("export-feedback", "开始日期不能晚于结束日期。", true);
      return;
    }
    start.disabled = end.disabled = submit.disabled = true;
    feedback("export-feedback", "正在准备导出…");
    try {
      const content = await generateCsv(start.value, end.value, controller.signal);
      if (!dialog.open || controller.signal.aborted) return;
      downloadCsv(title + "-" + start.value + "至" + end.value + ".csv", content);
      dialog.close();
    } catch (error) {
      if (!controller.signal.aborted) feedback("export-feedback", error.message, true);
    } finally {
      start.disabled = end.disabled = submit.disabled = false;
    }
  };
  dialog.showModal();
}

function downloadCsv(filename, content) {
  const url = URL.createObjectURL(new Blob([content], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const pages = Array.from(document.querySelectorAll("[data-page]"));
const navLinks = Array.from(document.querySelectorAll("[data-view]"));

function route(moveFocus = false) {
  const requested = location.hash.slice(1).replace(/^foods$/, "intake");
  const current = pages.find(page => page.dataset.page === requested) ?? pages[0];
  for (const page of pages) page.hidden = page !== current;
  for (const link of navLinks) {
    if (link.dataset.view === current.dataset.page) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  if (current.dataset.page === "progress") drawChart(sortedWeights().slice(-14));
  if (moveFocus) current.querySelector("h1").focus();
  document.dispatchEvent(new CustomEvent("nutrition-route", { detail: current.dataset.page }));
}

$("logout").addEventListener("click", async event => {
  const button = event.currentTarget;
  button.disabled = true;
  try {
    await api("/logout", { method: "POST" });
    $("app-content").hidden = true;
    location.replace("/");
  } catch (error) {
    const status = $("app-status");
    status.hidden = false;
    status.textContent = error.message;
    button.disabled = false;
  }
});

async function initializeApp() {
  try {
    const data = await api("/bootstrap");
    $("account-name").textContent = data.username;
    enableTheme(data.theme);
    state.isExample = !Nutrition.validProfile(data.profile);
    state.profile = state.isExample ? Nutrition.example : data.profile;
    state.meals = Nutrition.validMealRatios(data.ratios) ? data.ratios : [30, 40, 30];
    state.weights = data.weights;
    writeProfile(state.profile);
    mealFields.forEach((key, index) => { mealForm.elements[key].value = state.meals[index]; });
    weightForm.elements.date.value = today();
    weightForm.elements.date.max = today();
    viewMealTotal();
    renderCalculator();
    $("app-status").hidden = true;
    $("app-content").hidden = false;
    renderWeights();
    route();
    window.addEventListener("hashchange", () => route(true));
  } catch (error) {
    $("app-status").textContent = error.message + " 请刷新页面重试。";
  }
}

initializeApp();
window.addEventListener("resize", () => drawChart(sortedWeights().slice(-14)));
document.addEventListener("nutrition-theme-change", () => drawChart(sortedWeights().slice(-14)));
window.addEventListener("pageshow", event => {
  if (event.persisted) {
    $("app-content").hidden = true;
    location.reload();
  }
});
