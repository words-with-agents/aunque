import type { Norm } from "./logic.ts";

export const modal: [Norm, RegExp, "always"?][] = [
  ["must", /^(?:never|do not|don['’]t) forget to /i],
  [
    "needNot",
    /^(?:need not|no need to|needn['’]t|(?:do not|don['’]t) (?:need|have) to) /i,
  ],
  [
    "mustNot",
    /^(?:must never|must not|mustn['’]t|do not|don['’]t|never|no) /i,
  ],
  ["must", /^(?:must always|always) /i, "always"],
  ["must", /^(?:must|have to|are required to) /i],
  ["may", /^(?:may|can|are allowed to) /i],
];

export const englishObject = /^(?:a|an|the|this|that|these|those|your) \S/i;
export const politePrefix = /^please,? /i;

export function modalCue(text: string) {
  return text.replace(politePrefix, "").replace(/^you /i, "").replace(/:$/, " ");
}

export function uncertainList(title: string) {
  const cue = modalCue(title);
  const rule = modal.find(([, pattern]) => pattern.test(cue));
  return !!rule && rule[0] !== "must";
}
