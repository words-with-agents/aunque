const $ = (selector) => document.querySelector(selector);
const controls = document.querySelectorAll(".switches input");
let example;
let fixed = false;

function choices(selector, select) {
  const buttons = document.querySelectorAll(selector + " button");
  buttons.forEach((button, index) => {
    button.onclick = () => {
      if (button.getAttribute("aria-pressed") === "true") return;
      buttons.forEach((item) => item.setAttribute("aria-pressed", item === button));
      select(index);
    };
  });
  select(0);
}

function verdict(trace, result) {
  if (result.status === "gap") return `Neither rule says whether to ${trace.action}.`;
  if (result.status === "conflict") return `The agent must ${trace.action}, but the other rule forbids it.`;
  if (result.lines.includes(trace.lines[1])) return `The agent must not ${trace.action}.`;
  return `The agent must ${trace.action}.`;
}

function showCase() {
  const trace = fixed ? example.fixed : example.original;
  const index = Number(controls[0].checked) + 2 * Number(controls[1].checked);
  $("#verdict").textContent = verdict(trace, trace.cases[index]);
}

function renderPrompt(trace, highlights) {
  $("#prompt").replaceChildren();
  trace.text.split("\n").forEach((line, i) => {
    const row = document.createElement("li");
    row.value = i + 1;
    const index = trace.lines.indexOf(row.value);
    row.classList.toggle("hit", index !== -1);
    row.classList.toggle("heading", line.startsWith("#"));
    const phrase = highlights[index];
    if (phrase) {
      const start = line.toLowerCase().indexOf(phrase);
      const end = start + phrase.length;
      const mark = document.createElement("mark");
      mark.textContent = line.slice(start, end);
      row.append(line.slice(0, start), mark, line.slice(end));
    } else {
      row.textContent = line;
    }
    $("#prompt").append(row);
  });
}

function render() {
  const trace = fixed ? example.fixed : example.original;
  $("#demo").classList.toggle("fixed", fixed);
  $("#filename").textContent = example.file;
  const rail = example.kind === "conflict";
  $("#lint").textContent = fixed ? "No issues" : "logic." + example.kind;
  $(".switches").hidden = !rail;
  const icon = fixed && !rail ? "resolved" : example.kind;
  document.querySelectorAll("#junction svg").forEach((diagram) => {
    diagram.toggleAttribute("hidden", diagram.id !== icon);
  });
  $("#rules").replaceChildren();
  if (rail) renderConflict(trace);
  else if (example.kind === "cycle") renderCycle(trace);
  else renderDuplicate(trace);
  if (fixed) $("#fix").textContent = "Undo fix";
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

function renderConflict(trace) {
  renderPrompt(trace, fixed ? [example.exception] : ["send", "never send"]);
  $("#diagnosis").textContent = fixed
    ? "A submitted hotel receipt now overrides the voucher requirement."
    : "The rules conflict if the last train is cancelled and the passenger submitted a hotel receipt.";
  $("#fix").textContent = "Add receipt exception";
  controls.forEach((input, i) => (input.nextElementSibling.textContent = example.labels[i]));
  const lines = trace.lines.map((line) => "L" + line);
  const conflicts = trace.cases.filter((result) => result.status === "conflict").length;
  $("#summary").textContent = `Conflicting cases · ${conflicts} of ${trace.cases.length}`;
  rule("x", trace.action);
  rule(lines[0], (fixed ? "(A ∧ ¬B)" : "A") + " ⇒ Must(x)");
  rule(lines[1], "B ⇒ Forbid(x)");
  showCase();
}

function renderCycle(trace) {
  renderPrompt(trace, ["before", "before", "after merging"]);
  $("#diagnosis").textContent = fixed
    ? "Preview → Test → Merge"
    : "The preview must come both before and after the merge.";
  $("#fix").textContent = "Remove line " + example.original.lines.at(-1);
  $("#summary").textContent = fixed ? "Valid order" : "Circular dependency";
  rule("L" + trace.lines[0], "preview < test");
  rule("L" + trace.lines[1], "test < merge");
  if (!fixed) rule("L" + trace.lines[2], "merge < preview");
}

function renderDuplicate(trace) {
  renderPrompt(trace, fixed ? [] : ["never declare a winner", "never declare a winner"]);
  const saved = example.original.tokens - example.fixed.tokens;
  $("#diagnosis").textContent = fixed
    ? `Same rule, ${saved} fewer tokens.`
    : `Lines ${trace.lines.join(" and ")} repeat the same ban. One copy saves ${saved} tokens.`;
  $("#fix").textContent = `Remove line ${example.original.lines[1]}`;
  $("#summary").textContent = fixed ? "Same prohibition" : "Identical prohibitions";
  rule("R", "recount pending");
  rule("x", "declare a winner in the headline");
  for (const line of trace.lines) rule("L" + line, "R ⇒ Forbid(x)");
}

function showContext(full) {
  $("#context").setAttribute("aria-expanded", full);
  $("#context").textContent = full ? "Show excerpt" : "Show full prompt";
  $("#filename").hidden = !full;
  $("#editor").classList.toggle("full", full);
}

function showLogic(open) {
  $("#inspect").setAttribute("aria-expanded", open);
  $("#inspect").textContent = open ? "Hide logic" : "Inspect logic";
  $("#logic").hidden = !open;
}

choices("#checks", (index) => {
  example = window.traces[index];
  fixed = false;
  showContext(false);
  showLogic(false);
  controls.forEach((input) => (input.checked = true));
  render();
});
$("#context").onclick = () => showContext($("#filename").hidden);
$("#inspect").onclick = () => showLogic($("#logic").hidden);
$(".switches").onchange = showCase;
$("#fix").onclick = () => {
  fixed = !fixed;
  render();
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
      ? "No density score because the meaning changed."
      : `${+(200 / tokens).toFixed(2)} rules / 100 tokens · ${+(200 / length).toFixed(2)} rules / 100 characters`;
});
