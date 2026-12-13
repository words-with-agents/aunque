---
title: Acorta el texto sin perder un permiso
description: Comprueba la cobertura, las decisiones y los hechos antes de contar el ahorro de tokens.
navigation.title: Ediciones y fusiones
navigation.order: 5
---

Quitar doce tokens parece mejor que quitar dos. En este ejemplo, quitar doce impide publicar un informe incluso después de que lo apruebe el editor.

```text
The report is a PDF.
You must not publish the report.
If the editor approves, you may publish the report.
```

El primer enunciado aporta un hecho. Los otros dos expresan una prohibición general y un permiso con prioridad superior durante la revisión. Para comparar, conserva el hecho y sustituye solo las dos instrucciones.

## Tres maneras de acortar

**Conserva el permiso.** La primera versión permite esperar una vez aprobado el informe.

```text
Do not publish the report by default, but you may if the editor approves.
```

**Deja un vacío.** La segunda levanta la prohibición cuando llega la aprobación. Bajo estas reglas, el silencio deja sin especificar si existe permiso expreso.

```text
Do not publish the report unless the editor approves.
```

**Prohíbe incluso con aprobación.** La tercera elimina la excepción.

```text
Do not publish the report.
```

| Documento completo       | Tokens | Caracteres | Sin aprobación | Con aprobación  |
| ------------------------ | -----: | ---------: | -------------- | --------------- |
| Original                 |     24 |        105 | Prohibido      | Permitido       |
| Permiso conservado       |     22 |         94 | Prohibido      | Permitido       |
| Prohibición con `unless` |     16 |         74 | Prohibido      | Sin especificar |
| Excepción eliminada      |     12 |         47 | Prohibido      | Prohibido       |

Los recuentos usan `gpt-tokenizer@3.4.0`, codificación `o200k_base`, saltos de línea LF y ningún salto final. Si mides solo las dos instrucciones originales, son 18 tokens. La variante `Do not publish the report, but you may if the editor approves.` ocupa 14. Es otra comparación, sin el hecho ni las palabras `by default`.

## Tres controles antes de recomendar

1. **Cobertura.** Si añades `Use judgment.` a las dos instrucciones y solo se entienden dos de las tres líneas, queda texto por revisar. Suspende el cálculo.
2. **Fidelidad.** Compara qué se pierde y qué se añade. Cambiar `may` por `must` obliga a publicar. Eliminar la excepción falla en uno de los dos casos de revisión. Si mezclas dos borradores fuera de ámbito, el mismo fallo parece un acierto del 75 %.
3. **Hechos e instrucciones.** Quitar el dato del PDF conserva las decisiones y pierde información. Cuenta cada significado una vez y guarda sus citas.

Con el permiso conservado, el documento pasa de 4,17 a 4,55 hechos y de 8,33 a 9,09 instrucciones por cada cien tokens. Por cada cien caracteres pasa de 0,95 a 1,06 hechos y de 1,90 a 2,13 instrucciones. Estas densidades solo tienen sentido después de los tres controles.

## Qué puedes ejecutar en la base

En `ccb96fc`, usa `checkPromptEdit` para contrastar una edición con las unidades reconocidas, en orden. `suggestShorterPrompt` ensaya quitar una fórmula de cortesía inicial. Para este ejemplo necesitas el tokenizador indicado en el proyecto que lo ejecute.

```js
import { checkPromptEdit, suggestShorterPrompt } from "@words-with-agents/prompts";
import { encode } from "gpt-tokenizer/encoding/o200k_base";

const fact = "The report is a PDF.";
const entry = {
  id: "review",
  kind: "prompt",
  holes: 0,
  source: { path: "review.txt", line: 1, column: 1 },
  text: fact + "\nPlease read the draft.",
};
const options = { facts: [fact], countTokens: (text) => encode(text).length };
console.log(suggestShorterPrompt(entry, options)?.check);
console.log(checkPromptEdit(entry, "Read the draft.", options).recommend);
```

La primera edición mantiene el hecho y la instrucción. La segunda pierde el hecho y devuelve `false`. Las sugerencias contienen texto privado. Ninguna escribe en el archivo.

## Fusión propuesta en las ramas de trabajo

El siguiente bloque continúa el anterior con la propuesta de `35bc43b`. Para probarlo usa esa revisión del paquete. La base `ccb96fc` carece de `checkPromptMerge`.

```js
import { checkPromptMerge } from "@words-with-agents/prompts";

const report = {
  ...entry,
  text: [
    fact,
    "You must not publish the report.",
    "If the editor approves, you may publish the report.",
  ].join("\n"),
};
const policy = {
  ...options,
  scope: "review",
  authority: "policy",
  rank: 1,
  tokenizer: "gpt-tokenizer@3.4.0/o200k_base",
  exceptions: [
    {
      action: "publish the report",
      when: "the editor approves",
      authority: "editor",
      rank: 2,
    },
  ],
};
const merge = checkPromptMerge(report, policy);
const gap = checkPromptMerge(
  report,
  policy,
  "Do not publish the report unless the editor approves.",
);
console.log(merge.check.saved, merge.recommend);
console.log(gap.decisions.witnesses, gap.recommend);
```

La plantilla ahorra dos tokens. La alternativa con `unless` pierde el permiso en `inside.true` y deja un vacío. Si la frase excede la gramática admitida, la función puede devolver `null`. Una abstención deja la decisión abierta. Las funciones propuestas `readPromptMeaning` y `comparePromptMeaning` separan citas, unidades únicas y resultados por caso.

## Qué mostraron las pruebas

En 92 casos fijados antes de ampliar la gramática, el lector pasó de interpretar 8 de las 20 fusiones válidas a interpretar las 20. Recomendó 16. Las otras cuatro conservaban las decisiones sin ahorrar tokens. Entre los 72 cambios inseguros encontró 20 contraejemplos y se abstuvo en 52. Recomendó cero.

En otro ensayo, Astra 6.3 y 6.2 recibieron cuatro pares sintéticos cada uno. Las ocho respuestas libres usaron `unless` y perdieron el permiso. Las ocho guiadas lo conservaron. Generar estas últimas costó 792 tokens y ahorró ocho en total. Para esta estructura, prueba primero la plantilla local. La muestra sirve para probar el verificador y resulta insuficiente para clasificar modelos.

Un último control distingue una condición necesaria de una orden.

```text
Publish the draft only if approved.
If urgent, publish the draft.
```

La urgencia sin aprobación hace chocar las dos instrucciones. La ampliación de `35bc43b` comprueba este caso localmente con un imperativo inglés conocido y una condición final simple. La aprobación por sí sola no exige publicar.
