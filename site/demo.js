const $ = (selector) => document.querySelector(selector);
const controls = document.querySelectorAll(".switches input");
const tracks = document.querySelectorAll(".track");
const verbs = { must: "Must", mustNot: "Must not", may: "May" };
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
  if (result.status === "gap") return "No rule applies";
  if (result.status === "conflict") return "Conflicting instructions";
  if (result.lines.includes(trace.lines[1])) return "Forbidden";
  return trace.norms[0] === "may" ? "Allowed" : "Required";
}

function showCase(index) {
  const trace = fixed ? example.fixed : example.original;
  const result = trace.cases[index];
  controls.forEach((input, i) => {
    input.checked = Boolean(index & (1 << i));
    const line = trace.lines[i];
    tracks[i].textContent = "L" + line + " · " + verbs[trace.norms[i]];
    tracks[i].classList.toggle("active", result.lines.includes(line));
    $("#prompt").children[line - 1].classList.toggle("active", result.lines.includes(line));
  });
  $("#junction").className = result.status;
  $("#verdict").textContent = verdict(trace, result);
  $("#matrix")
    .querySelectorAll("button")
    .forEach((row, i) => row.setAttribute("aria-pressed", i === index));
  $("#theorem").textContent = trace.proof
    .split("\n")
    .filter(
      (line) => line.startsWith("def rules") || line.startsWith("theorem case_" + index + " "),
    )
    .join("\n\n");
  const code = { clear: "0 = clear", gap: "1 = gap", conflict: "2 = conflict" };
  $("#translation").textContent =
    `Case ${index} · ${code[result.status]}. The list contains the active rules. Rule 0 comes from line ${trace.lines[0]}, rule 1 from line ${trace.lines[1]}.`;
}

function render(index) {
  const trace = fixed ? example.fixed : example.original;
  $("#demo").classList.toggle("fixed", fixed);
  $("#filename").textContent = example.file;
  $("#change").textContent = (fixed ? "Added to line " : "Add to line ") + trace.lines[0];
  $("#addition").textContent = "+ " + example.exception;
  $("#question").textContent = example.question;
  $("#lint").textContent = fixed ? "No conflicts" : "logic.conflict";
  $("#fix").textContent = fixed ? "↶ Undo fix" : "Apply exception →";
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
  controls.forEach((input, i) => (input.nextElementSibling.textContent = example.labels[i]));
  $("#action").textContent = example.question;
  $("#rules").replaceChildren();
  trace.lines.forEach((line, i) => {
    const row = document.createElement("div");
    const id = document.createElement("strong");
    id.textContent = "L" + line + " → Rule " + i;
    const guard = example.labels[i] + (fixed && i === 0 ? " AND NOT " + example.labels[1] : "");
    row.append(id, guard + " → " + verbs[trace.norms[i]] + " " + trace.action);
    $("#rules").append(row);
  });
  $("#matrix").replaceChildren();
  const header = document.createElement("div");
  for (const label of [...example.labels, "Decision"]) {
    const cell = document.createElement("span");
    cell.textContent = label;
    header.append(cell);
  }
  $("#matrix").append(header);
  trace.cases.forEach((result, index) => {
    const row = document.createElement("button");
    const values = [index & 1 ? "Yes" : "No", index & 2 ? "Yes" : "No"];
    const label = result.status === "conflict" ? "Conflict" : verdict(trace, result);
    for (const value of [...values, label]) {
      const cell = document.createElement("span");
      cell.textContent = value;
      row.append(cell);
    }
    row.setAttribute(
      "aria-label",
      example.labels
        .map((l, i) => l + " " + values[i])
        .concat(label)
        .join(", "),
    );
    row.onclick = () => showCase(index);
    $("#matrix").append(row);
  });
  $("#download").download = example.file.replace(".md", fixed ? "-fixed.lean" : ".lean");
  $("#download").href = "data:text/plain;charset=utf-8," + encodeURIComponent(trace.proof);
  $("#path").textContent = example.file;
  $("#source-name").textContent = example.file;
  $("#source").textContent = trace.text;
  $("#command").textContent = "prompts doctor " + example.file;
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
  const tokens = [11, 17, 16][index];
  const length = edits[index].querySelector("p").textContent.length;
  $("#bar").style.width = (tokens / 18) * 100 + "%";
  $("#measure").textContent = `${tokens} tokens · ${length} characters`;
  $("#density").textContent =
    index === 0
      ? "Density withheld"
      : `${+(200 / tokens).toFixed(2)} rules / 100 tokens · ${+(200 / length).toFixed(2)} / 100 characters`;
});
