const $ = (selector) => document.querySelector(selector);
const controls = document.querySelectorAll(".switches input");
const circles = document.querySelectorAll("#junction circle");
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
  return "Required";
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
}

function render(index) {
  const trace = fixed ? example.fixed : example.original;
  $("#demo").classList.toggle("fixed", fixed);
  $("#filename").textContent = example.file;
  const rail = example.kind === "conflict";
  $("#lint").textContent = fixed ? "No issues" : "logic." + example.kind;
  $(".switches").hidden = !rail;
  document.querySelectorAll("#junction svg").forEach((diagram) => {
    diagram.toggleAttribute("hidden", diagram.id !== example.kind);
  });
  $("#prompt").replaceChildren();
  trace.text.split("\n").forEach((line, i) => {
    const row = document.createElement("li");
    if (trace.lines.includes(i + 1)) {
      const added = rail && fixed && i + 1 === trace.lines[0];
      let phrase;
      if (rail) phrase = added ? example.exception : line.split(", ")[1].slice(0, -1);
      else if (example.kind === "cycle") phrase = line.slice(0, -1);
      else phrase = "never declare a winner in the headline";
      const start = line.toLowerCase().indexOf(phrase.toLowerCase());
      const end = start + phrase.length;
      row.classList.toggle("active", !rail);
      const mark = document.createElement("mark");
      if (added) mark.className = "added";
      mark.textContent = line.slice(start, end);
      row.append(line.slice(0, start), mark, line.slice(end));
    } else {
      row.textContent = line;
      if (line.startsWith("#")) row.className = "heading";
    }
    $("#prompt").append(row);
  });
  $("#rules").replaceChildren();
  if (rail) {
    renderConflict(trace, index);
  } else if (example.kind === "cycle") {
    renderCycle(trace);
  } else {
    renderDuplicate(trace);
  }
  if (fixed) $("#fix").textContent = "↶ Undo";
  $("#path").textContent = example.file;
  $("#source").textContent = trace.text;
}

function rule(label, formula) {
  const row = document.createElement("div");
  const id = document.createElement("strong");
  id.textContent = label;
  row.classList.toggle("definition", label === "x" || label === "R");
  row.append(id, formula);
  $("#rules").append(row);
}

function renderConflict(trace, index) {
  $("#addition").textContent = (fixed ? "✓ " : "+ ") + example.exception;
  $("#fix").textContent = "Apply fix";
  controls.forEach((input, i) => (input.previousElementSibling.textContent = example.labels[i]));
  $("#action").textContent = trace.action + "?";
  const lines = trace.lines.map((line) => "L" + line);
  document.querySelectorAll("#conflict text").forEach((label, i) => (label.textContent = lines[i]));
  const conflicts = trace.cases.filter((result) => result.status === "conflict").length;
  $("#summary").textContent = `Conflicting cases · ${conflicts} of ${trace.cases.length}`;
  rule("x", trace.action);
  rule(lines[0], (fixed ? "(A ∧ ¬B)" : "A") + " ⇒ Must(x)");
  rule(lines[1], "B ⇒ Forbid(x)");
  showCase(index);
}

function renderCycle(trace) {
  $("#addition").textContent = fixed ? "✓ Removed line 7" : "− Line 7 · Preview after merge";
  $("#fix").textContent = "Remove loop";
  $("#junction").className = fixed ? "clear" : "conflict";
  $("#action").textContent = "Can this PR be merged?";
  $("#verdict").textContent = fixed ? "Preview first" : "Blocked";
  $("#summary").textContent = fixed ? "Valid order" : "Circular dependency";
  rule("L" + trace.lines[0], "preview < test");
  rule("L" + trace.lines[1], "test < merge");
  if (!fixed) rule("L" + trace.lines[2], "merge < preview");
}

function renderDuplicate(trace) {
  $("#addition").textContent = fixed ? "✓ Removed line 7" : "− Line 7 · Repeated rule";
  $("#fix").textContent = "Keep one copy";
  $("#junction").className = fixed ? "clear" : "conflict";
  const saved = example.original.tokens - example.fixed.tokens;
  $("#action").textContent = fixed
    ? `Same rule, ${saved} fewer tokens`
    : `Removing L7 saves ${saved} tokens`;
  $("#verdict").textContent = `${trace.tokens} tokens`;
  $("#summary").textContent = fixed ? "Same prohibition" : "Identical prohibitions";
  rule("R", "recount pending");
  rule("x", "declare a winner in the headline");
  for (const line of trace.lines) rule("L" + line, "R ⇒ Forbid(x)");
}

choices("#checks", (index) => {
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

$('nav a[href="#inside"]').onclick = () => {
  $("#local").open = true;
};

const edits = document.querySelectorAll("article");
choices(".options", (index) => {
  edits.forEach((edit, i) => (edit.hidden = i !== index));
  const tokens = [13, 18, 19][index];
  const length = edits[index].querySelector("p").textContent.length;
  $("#bar").style.width = (tokens / 20) * 100 + "%";
  $("#measure").textContent =
    `−${20 - tokens} ${tokens === 19 ? "token" : "tokens"} · ${length} characters`;
  $("#density").textContent =
    index === 0
      ? "Density withheld"
      : `${+(200 / tokens).toFixed(2)} rules / 100 tokens · ${+(200 / length).toFixed(2)} / 100 characters`;
});
