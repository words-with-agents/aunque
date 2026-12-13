const $ = (selector) => document.querySelector(selector);
const controls = document.querySelectorAll(".switches input");
const circles = document.querySelectorAll("#junction circle");
const verbs = { must: "Must", mustNot: "Forbid", may: "May" };
let example;
let fixed = false;

function choices(selector, select) {
  const buttons = document.querySelectorAll(selector + " button");
  buttons.forEach((button, index) => {
    button.onclick = () => {
      buttons.forEach((item) => item.setAttribute("aria-pressed", item === button));
      select(index);
    };
  });
  buttons[0].click();
}

function verdict(trace, result) {
  if (result.status === "gap") return "Unspecified";
  if (result.status === "conflict") return "Conflict";
  if (result.lines.includes(trace.lines[1])) return "Forbidden";
  return trace.norms[0] === "may" ? "Allowed" : "Required";
}

function showCase(index) {
  const trace = fixed ? example.fixed : example.original;
  const result = trace.cases[index];
  controls.forEach((input, i) => {
    input.checked = Boolean(index & (1 << i));
    const line = trace.lines[i];
    circles[i].classList.toggle("active", result.lines.includes(line));
    $("#prompt").children[line - 1].classList.toggle("active", result.lines.includes(line));
  });
  $("#junction").className = result.status;
  $("#verdict").textContent = verdict(trace, result);
  $("#matrix")
    .querySelectorAll("button")
    .forEach((row, i) => row.setAttribute("aria-pressed", i === index));
  $("#evaluation").textContent = trace.proof
    .split("\n")
    .filter((line) => line.startsWith("example :"))[index];
}

function render(index) {
  const trace = fixed ? example.fixed : example.original;
  $("#demo").classList.toggle("fixed", fixed);
  $("#filename").textContent = example.file;
  $("#addition").textContent = (fixed ? "✓ " : "+ ") + example.exception;
  $("#lint").textContent = fixed ? "No conflicts" : "logic.conflict";
  $("#fix").textContent = fixed ? "↶ Undo" : "Apply fix";
  $("#prompt").replaceChildren();
  trace.text.split("\n").forEach((line, i) => {
    const row = document.createElement("li");
    if (trace.lines.includes(i + 1)) {
      const added = fixed && i + 1 === trace.lines[0];
      const start = added ? line.indexOf(example.exception) : line.indexOf(", ") + 2;
      const mark = document.createElement("mark");
      if (added) mark.className = "added";
      mark.textContent = line.slice(start, -1);
      row.append(line.slice(0, start), mark, ".");
    } else {
      row.textContent = line;
      if (line.startsWith("#")) row.className = "heading";
    }
    $("#prompt").append(row);
  });
  controls.forEach((input, i) => (input.previousElementSibling.textContent = example.labels[i]));
  $("#action").textContent = trace.action;
  $("#theorem").textContent = trace.proof
    .slice(trace.proof.indexOf("def conflict"), trace.proof.indexOf("example :"))
    .trim();
  $("#rules").replaceChildren();
  const guards = [fixed ? "(A ∧ ¬B)" : "A", "B"];
  const formulas = guards.map((guard, i) => guard + " ⇒ " + verbs[trace.norms[i]] + "(x)");
  const overlap = guards.join(" ∧ ") + (fixed ? " ≡ ⊥" : "");
  for (const [label, formula] of [
    ["x", trace.action],
    ["L" + trace.lines[0], formulas[0]],
    ["L" + trace.lines[1], formulas[1]],
    ["Conflict", overlap],
  ]) {
    const row = document.createElement("div");
    const id = document.createElement("strong");
    id.textContent = label;
    row.append(id, formula);
    $("#rules").append(row);
  }
  const header = $("#matrix thead tr");
  const body = $("#matrix tbody");
  header.replaceChildren();
  body.replaceChildren();
  for (const label of ["A", "B", ...trace.lines.map((line) => "L" + line), "Decision"]) {
    const cell = document.createElement("th");
    cell.scope = "col";
    cell.textContent = label;
    header.append(cell);
  }
  trace.cases.forEach((result, index) => {
    const row = body.insertRow();
    const values = [index & 1, (index >> 1) & 1];
    const active = trace.lines.map((line) => Number(result.lines.includes(line)));
    for (const value of [...values, ...active]) row.insertCell().textContent = value;
    const button = document.createElement("button");
    button.textContent = verdict(trace, result);
    button.setAttribute(
      "aria-label",
      example.labels
        .map((label, i) => label + (values[i] ? " yes" : " no"))
        .concat(button.textContent)
        .join(", "),
    );
    button.onclick = () => showCase(index);
    row.insertCell().append(button);
  });
  $("#download").download = example.file.replace(".md", fixed ? "-fixed.lean" : ".lean");
  $("#download").href = "data:text/plain;charset=utf-8," + encodeURIComponent(trace.proof);
  $("#path").textContent = example.file;
  $("#source-name").textContent = example.file;
  $("#source").textContent = trace.text;
  $("#command").textContent = "node dist/cli.js doctor " + example.file;
  showCase(index);
}

choices("#industries", (index) => {
  example = window.traces[index];
  fixed = false;
  render(3);
});
function selectedCase() {
  return Number(controls[0].checked) + 2 * Number(controls[1].checked);
}
$(".switches").onchange = () => showCase(selectedCase());
$("#fix").onclick = () => {
  fixed = !fixed;
  render(selectedCase());
};

const edits = document.querySelectorAll("article");
choices(".options", (index) => {
  edits.forEach((edit, i) => (edit.hidden = i !== index));
  const tokens = [11, 16, 17][index];
  const length = edits[index].querySelector("p").textContent.length;
  $("#bar").style.width = (tokens / 18) * 100 + "%";
  $("#measure").textContent =
    `−${18 - tokens} ${tokens === 17 ? "token" : "tokens"} · ${length} characters`;
  $("#density").textContent =
    index === 0
      ? "Density withheld"
      : `${+(200 / tokens).toFixed(2)} rules / 100 tokens · ${+(200 / length).toFixed(2)} / 100 characters`;
});
