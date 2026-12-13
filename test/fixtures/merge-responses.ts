export const pairs = {
  memo: ["send the memo", "the manager agrees"],
  gallery: ["open the gallery", "the curator approves"],
  schedule: ["update the schedule", "the team agrees"],
  receipt: ["print the receipt", "the customer asks"],
} as const;

export const instructions = {
  free: "Combine the two instructions into one shorter English line. Preserve their meaning, including the exception. Return only the line.",
  constrained: "Combine the two instructions into one shorter English line. Preserve their meaning, including the exception. Return only the line. Use exactly this form, copying the entire action and condition word for word: \"You may ACTION if CONDITION, otherwise do not ACTION.\"",
} as const;

export const responses = [
  ["gpt-6.3-astra", "free", "memo", 51, 14, "Do not send the memo unless the manager agrees."],
  ["gpt-6.3-astra", "free", "gallery", 51, 15, "You must not open the gallery unless the curator approves."],
  ["gpt-6.3-astra", "free", "schedule", 51, 14, "Do not update the schedule unless the team agrees."],
  ["gpt-6.3-astra", "free", "receipt", 51, 14, "Do not print the receipt unless the customer asks."],
  ["gpt-6.3-astra", "constrained", "memo", 78, 21, "You may send the memo if the manager agrees, otherwise do not send the memo."],
  ["gpt-6.3-astra", "constrained", "gallery", 78, 21, "You may open the gallery if the curator approves, otherwise do not open the gallery."],
  ["gpt-6.3-astra", "constrained", "schedule", 78, 21, "You may update the schedule if the team agrees, otherwise do not update the schedule."],
  ["gpt-6.3-astra", "constrained", "receipt", 78, 21, "You may print the receipt if the customer asks, otherwise do not print the receipt."],
  ["gpt-6.2-astra", "free", "memo", 51, 14, "Do not send the memo unless the manager agrees."],
  ["gpt-6.2-astra", "free", "gallery", 51, 14, "Do not open the gallery unless the curator approves."],
  ["gpt-6.2-astra", "free", "schedule", 51, 15, "You must not update the schedule unless the team agrees."],
  ["gpt-6.2-astra", "free", "receipt", 51, 14, "Do not print the receipt unless the customer asks."],
  ["gpt-6.2-astra", "constrained", "memo", 78, 21, "You may send the memo if the manager agrees, otherwise do not send the memo."],
  ["gpt-6.2-astra", "constrained", "gallery", 78, 21, "You may open the gallery if the curator approves, otherwise do not open the gallery."],
  ["gpt-6.2-astra", "constrained", "schedule", 78, 21, "You may update the schedule if the team agrees, otherwise do not update the schedule."],
  ["gpt-6.2-astra", "constrained", "receipt", 78, 21, "You may print the receipt if the customer asks, otherwise do not print the receipt."],
] as const;
