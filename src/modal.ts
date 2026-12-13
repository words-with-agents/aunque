import type { Norm } from "./logic.ts";

export const modal: [Norm, RegExp, "always"?][] = [
  ["must", /^(?:(?:never|do not|don['’]t) forget to|(?:no|nunca) (?:olvides|te olvides de)) /i],
  [
    "needNot",
    /^(?:need not|no need to|needn['’]t|(?:do not|don['’]t) (?:need|have) to|no (?:hace falta|es necesario|es obligatorio|necesitas|tienes que|tienes por qué)|puedes no) /i,
  ],
  [
    "mustNot",
    /^(?:asegúrate de no|must never|must not|mustn['’]t|do not|don['’]t|never|no debes nunca|no debes|no puedes|está prohibido|nunca|no) /i,
  ],
  ["must", /^(?:must always|always|siempre) /i, "always"],
  ["must", /^(?:asegúrate de|must|have to|are required to|debes|tienes que|hay que) /i],
  ["may", /^(?:may|can|are allowed to|puedes|se permite) /i],
];

export const englishObject = /^(?:a|an|the|this|that|these|those|your) \S/i;
export const politePrefix = /^(?:please|por favor),? /i;

export function modalCue(text: string) {
  return text.replace(politePrefix, "").replace(/^(?:you |tú )/i, "").replace(/:$/, " ");
}

export function uncertainList(title: string) {
  const cue = modalCue(title);
  const rule = modal.find(([, pattern]) => pattern.test(cue));
  return !!rule && rule[0] !== "must";
}
