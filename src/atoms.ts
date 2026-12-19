export interface AtomRule {
  name: string;
  apply: (text: string) => string;
}

const triggerVerbs = new Set(
  "ask approve confirm deploy install merge publish request review update".split(" "),
);

function participleBase(word: string) {
  const bases = [
    word.slice(0, -2),
    word.slice(0, -1),
    word.endsWith("ied") ? word.slice(0, -3) + "y" : "",
    word[word.length - 3] === word[word.length - 4] ? word.slice(0, -3) : "",
  ].filter((base) => triggerVerbs.has(base));
  return bases.length === 1 ? bases[0] : undefined;
}

function thirdPerson(base: string) {
  if (/[^aeiou]y$/.test(base)) return base.slice(0, -1) + "ies";
  return /(?:ch|sh|s|x|z|o)$/.test(base) ? base + "es" : base + "s";
}

export const atomRules: AtomRule[] = [
  { name: "lowercase", apply: (text) => text.toLowerCase() },
  {
    name: "punctuation",
    apply: (text) =>
      text
        .replace(/[’‘]/g, "'")
        .replace(/[`"“”*]/g, "")
        .replace(/[.!?]+(?=\s|$)/g, "")
        .replace(/\s+/g, " ")
        .trim(),
  },
  {
    name: "contraction",
    apply: (text) =>
      text.replace(/\b(is|are|was|were|has|have|had|does|do|did)n't\b/g, "$1 not"),
  },
  { name: "leading-the", apply: (text) => text.replace(/^the (?=\S)/, "") },
  {
    name: "present-perfect",
    apply: (text) =>
      text.replace(/\b(has|have) (\w+ed)\b/g, (match, aux: string, word: string) => {
        const base = participleBase(word);
        return base ? (aux === "has" ? thirdPerson(base) : base) : match;
      }),
  },
];

export function normalizeAtom(text: string) {
  return atomRules.reduce((value, rule) => rule.apply(value), text);
}
