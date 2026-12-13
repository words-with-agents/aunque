const order = document.querySelector("#order button");
order.addEventListener("click", () => {
  const fixed = document.querySelector("#diagnosis").classList.toggle("ok");
  for (const part of document.querySelectorAll("#second > span, #diagnosis > div")) {
    part.hidden = !part.hidden;
  }
  order.textContent = fixed ? "Restore original" : "Put review first";
});

document.querySelector("#edits fieldset").addEventListener("change", (event) => {
  const faithful = event.target.value === "10";
  document.querySelector("#faithful").hidden = !faithful;
  document.querySelector("#changed").hidden = faithful;
});
