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
  $("#evaluation").textContent = trace.proof
    .split("\n")
    .filter((line) => line.startsWith("example :"))[index];
}

function render(index) {
  const trace = fixed ? example.fixed : example.original;
  $("#demo").classList.toggle("fixed", fixed);
  $("#filename").textContent = example.file;
  const rail = example.kind === "conflict";
  $("#lint").textContent = fixed ? "No issues" : "logic." + example.kind;
  $(".switches").hidden = !rail;
  $("#evaluation").hidden = !rail;
  document.querySelectorAll("#junction svg").forEach((diagram) => {
    diagram.toggleAttribute("hidden", diagram.id !== example.kind);
  });
  $("#prompt").replaceChildren();
  trace.text.split("\n").forEach((line, i) => {
    const row = document.createElement("li");
    if (trace.lines.includes(i + 1)) {
      const added = rail && fixed && i + 1 === trace.lines[0];
      const phrase =
        example.kind === "duplicate" ? "never send a push alert" : line.split(", ")[1].slice(0, -1);
      const start = line.toLowerCase().indexOf(added ? example.exception : phrase);
      const end = added ? line.length - 1 : start + phrase.length;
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
  $("#download").download = example.file.replace(".md", fixed ? "-fixed.lean" : ".lean");
  $("#download").href = "data:text/plain;charset=utf-8," + encodeURIComponent(trace.proof);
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
  $("#scope").textContent =
    "Lean checks the extracted rules for conflicts across all four combinations of A and B. You decide whether the rules match your intent.";
  $("#theorem").textContent = trace.proof
    .slice(trace.proof.indexOf("def conflict"), trace.proof.indexOf("example :"))
    .trim();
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
  $("#addition").textContent = fixed ? "✓ Removed line 3" : "− Line 3 · Publish before build";
  $("#fix").textContent = "Remove loop";
  $("#junction").className = fixed ? "clear" : "conflict";
  $("#action").textContent = "Can each step run once?";
  $("#verdict").textContent = fixed ? "Build first" : "No first step";
  $("#summary").textContent = fixed ? "Valid order" : "Circular dependency";
  rule("L1", "build < review");
  rule("L2", "review < publish");
  if (!fixed) rule("L3", "publish < build");
  $("#scope").textContent = fixed
    ? "Lean verifies one valid schedule. Build at time 0, review at 1 and publish at 2."
    : "Lean proves there is no schedule that satisfies all three constraints. Steps 0, 1 and 2 represent build, review and publish.";
  $("#theorem").textContent = trace.proof
    .slice(trace.proof.indexOf(fixed ? "theorem feasible" : "theorem impossible"))
    .trim();
}

function renderDuplicate(trace) {
  $("#addition").textContent = fixed ? "✓ Removed line 2" : "− Line 2 · Repeated rule";
  $("#fix").textContent = "Keep one copy";
  $("#junction").className = fixed ? "clear" : "conflict";
  const saved = example.original.tokens - example.fixed.tokens;
  $("#action").textContent = fixed
    ? `Same rule, ${saved} fewer tokens`
    : `Removing L2 saves ${saved} tokens`;
  $("#verdict").textContent = `${trace.tokens} tokens`;
  $("#summary").textContent = fixed ? "Same prohibition" : "Identical prohibitions";
  rule("R", "recount pending");
  rule("x", "send a push alert");
  for (const line of trace.lines) rule("L" + line, "R ⇒ Forbid(x)");
  $("#scope").textContent =
    "Lean checks that alerts are forbidden exactly when a recount is pending. Otherwise these rules leave the decision open.";
  $("#theorem").textContent = trace.proof.slice(trace.proof.indexOf("def forbids")).trim();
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
