const english = new Set(
  `the of and to is are be if when before after never must should not it for with that this on as or any each unless then than only until while whenever always`.split(
    " ",
  ),
);

const other = new Set(
  `el la los las del que una por con para se si es son cuando antes nunca debe siempre sin como pero más
  der die das und ist nicht mit für von zu den dem ein eine wenn vor immer niemals muss oder auch
  le les des et est pas pour dans qui sur avec jamais toujours ne ou
  não os da em quando uma deve sempre`.split(/\s+/),
);

const minWords = 12;
const nonAscii = /\P{ASCII}/u;
const nonLatinLetter = /(?=\p{L})\P{Script=Latin}/gu;

/** Whether most of the prose is written in a language other than English. */
export function looksNonEnglish(text: string) {
  let prose = text;
  if (prose.includes("```") || prose.includes("~~~"))
    prose = prose.replace(/(`{3,}|~{3,})[\s\S]*?(?:\1|$)/g, " ");
  if (prose.includes("`"))
    prose = prose.replace(/(?<!`)(`+)(?!`)[^\n]*?(?<!`)\1(?!`)/g, " ");
  if (/https?:\/\/|www\./i.test(prose))
    prose = prose.replace(/\b(?:https?:\/\/|www\.)\S+/gi, " ");
  const words = prose.toLowerCase().match(/\p{L}+/gu) ?? [];
  if (words.length < minWords) return false;
  if (nonAscii.test(prose)) {
    const foreignScript = prose.match(nonLatinLetter)?.length ?? 0;
    if (foreignScript > 0) {
      const letters = prose.match(/\p{L}/gu) ?? [];
      if (foreignScript / letters.length > 0.3) return true;
    }
  }
  let en = 0;
  let foreign = 0;
  for (const word of words) {
    if (english.has(word)) en++;
    else if (other.has(word)) foreign++;
  }
  return foreign / words.length >= 0.15 && foreign > 2 * en;
}
