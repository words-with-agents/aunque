const examples = window.traces;
const controls = document.querySelectorAll("#facts input");
const diagnosis = document.querySelector("#diagnosis");
const matrix = document.querySelector("#matrix");
const verbs = { must: "must", mustNot: "must not", may: "may" };
const labels = { must: "Required", mustNot: "Forbidden", may: "Allowed" };
let current;

function describe({ status, effective }) {
  if (status === "gap")
    return ["Gap", "Neither line covers this situation. The prompt leaves the decision open."];
  const rule = current.rules[effective[0]];
  if (status === "conflict") {
    return [
      "Conflict",
      `Line 1 says the agent ${verbs[rule.norm]} ${rule.action}. Line 2 forbids it.`,
    ];
  }
  return [
    labels[rule.norm],
    `Only line ${Number(effective[0]) + 1} applies. The agent ${verbs[rule.norm]} ${rule.action}.`,
  ];
}

function selectCase(index) {
  controls.forEach((input, i) => {
    input.checked = Boolean(index & (1 << i));
  });
  const result = current.cases[index];
  const [title, reason] = describe(result);
  diagnosis.querySelector("strong").textContent = title;
  diagnosis.querySelector("span").textContent = reason;
  diagnosis.className = "result " + result.status;
  matrix
    .querySelectorAll("button")
    .forEach((row, i) => row.setAttribute("aria-pressed", i === index));
  document.querySelector("#theorem").textContent = current.proof
    .split("\n")
    .filter((line) => line.startsWith("def rules") || line.startsWith(`theorem case_${index} `))
    .join("\n\n");
  const codes = {
    clear: "0 means a clear decision",
    gap: "1 means no rule applies",
    conflict: "2 means the rules conflict",
  };
  document.querySelector("#translation").textContent =
    `In case ${index}, ${codes[result.status]}. The list [${result.effective.join(", ")}] gives the active rule IDs, starting at 0.`;
}

function showExample(example) {
  current = example;
  const prompt = document.querySelector("#prompt");
  const rules = document.querySelector("#rules");
  prompt.replaceChildren();
  rules.replaceChildren();
  matrix.replaceChildren();
  example.rules.forEach((rule, i) => {
    const line = document.createElement("li");
    line.textContent = rule.quote;
    prompt.append(line);
    const condition = rule.condition[0].toUpperCase() + rule.condition.slice(1);
    controls[i].nextElementSibling.textContent = condition;
    const item = document.createElement("p");
    const id = document.createElement("strong");
    id.textContent = `Line ${i + 1} → Rule ${i}`;
    item.append(
      id,
      `${condition} = ${rule.positive ? "yes" : "no"} → ${verbs[rule.norm]} ${rule.action}`,
    );
    rules.append(item);
  });
  const header = document.createElement("div");
  for (const input of controls) {
    const cell = document.createElement("span");
    cell.textContent = input.nextElementSibling.textContent;
    header.append(cell);
  }
  header.append("Decision");
  matrix.append(header);
  example.cases.forEach((result, index) => {
    const row = document.createElement("button");
    const values = [index & 1 ? "Yes" : "No", index & 2 ? "Yes" : "No", describe(result)[0]];
    for (const value of values) {
      const cell = document.createElement("span");
      cell.textContent = value;
      row.append(cell);
    }
    row.setAttribute(
      "aria-label",
      example.rules
        .map((rule, i) => rule.condition + " " + values[i])
        .concat(values[2])
        .join(", "),
    );
    row.onclick = () => selectCase(index);
    matrix.append(row);
  });
  const link = document.querySelector("#download");
  link.download = example.name + ".lean";
  link.href = "data:text/plain;charset=utf-8," + encodeURIComponent(example.proof);
  selectCase(example.cases.findIndex((c) => c.status === "conflict"));
}

for (const example of examples) {
  const button = document.createElement("button");
  button.textContent = example.name;
  button.onclick = () => {
    for (const choice of button.parentElement.children)
      choice.setAttribute("aria-pressed", choice === button);
    showExample(example);
  };
  document.querySelector("#industries").append(button);
}
document.querySelector("#industries button").click();
document.querySelector("#facts").onchange = () =>
  selectCase(Number(controls[0].checked) + 2 * Number(controls[1].checked));
document.querySelector("#edits fieldset").onchange = (event) => {
  for (const view of document.querySelectorAll("#edits [aria-live] > div")) {
    view.hidden = view.id !== event.target.value;
  }
};
