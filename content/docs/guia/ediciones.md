---
title: Acorta el texto sin perder un permiso
description: Comprueba la cobertura, las decisiones y los hechos antes de contar el ahorro de tokens.
navigation.title: Ediciones y fusiones
navigation.group: Guías
navigation.order: 8
---

Te proponen acortar un prompt de tres líneas. Una reescritura ahorra 2 tokens. Otra ahorra 12. A primera vista, quitar 12 tokens parece seis veces mejor. En la práctica, quitar esos 12 tokens impide publicar el informe incluso después de que el editor lo apruebe.

Partimos de este texto original.

```text
The report is a PDF.
You must not publish the report.
If the editor approves, you may publish the report.
```

Aquí conviven tres piezas distintas.

1. El **hecho** se expresa con `The report is a PDF.`
2. La **prohibición general** (`mustNot`, prioridad base) dice `You must not publish the report.`
3. El **permiso con prioridad superior** durante la revisión (`may`) dice `If the editor approves, you may publish the report.`

Para comparar con rigor, conservamos intacto el hecho de la primera línea y sustituimos únicamente las dos instrucciones.

## 1. Tres maneras de acortar (y qué se rompe en cada una)

### 1. Conserva el permiso (ahorra 2 tokens)

```text
Do not publish the report by default, but you may if the editor approves.
```

Sin aprobación rige la prohibición. Con aprobación sigue habiendo permiso expreso. El agente puede publicar o esperar.

### 2. Deja un vacío con `unless` (ahorra 8 tokens)

```text
Do not publish the report unless the editor approves.
```

En esta frase, `unless` levanta la prohibición cuando aprueba el editor, pero **no formula ningún permiso expreso**. Bajo las reglas de [Permisos y conflictos](/docs/guia/decisiones), el silencio no crea `may`. Deja el caso sin especificar (`gap`).

### 3. Elimina la excepción (ahorra 12 tokens)

```text
Do not publish the report.
```

Ahorra la mitad del documento, pero prohíbe publicar incluso con la aprobación del editor.

### Comparación medida

| Documento completo (con el hecho) | Tokens | Caracteres | Sin aprobación | Con aprobación  |
| --------------------------------- | -----: | ---------: | -------------- | --------------- |
| Original                          |     24 |        105 | Prohibido      | Permitido       |
| Permiso conservado                |     22 |         94 | Prohibido      | Permitido       |
| Prohibición con `unless`          |     16 |         74 | Prohibido      | Sin especificar |
| Excepción eliminada               |     12 |         47 | Prohibido      | Prohibido       |

Todos los recuentos usan `gpt-tokenizer@3.4.0`, codificación `o200k_base`, saltos de línea `LF` y ningún salto final. Si mides solo las dos instrucciones originales (sin el hecho), son 18 tokens. La variante `Do not publish the report, but you may if the editor approves.` ocupa 14 tokens, porque además omite el hecho y las palabras `by default`.

## 2. Tres controles antes de calcular ahorro o densidad

Comprueba estas tres condiciones en orden. Si alguna falla, vuelve al texto antes de calcular el ahorro.

```mermaid
flowchart TD
  A["Cobertura completa"] -->|Sí| B["Mismas decisiones"]
  B -->|Sí| C["Mismos hechos"]
  C -->|Sí| D["Compara los tokens"]
```

1. **Cobertura.** Si añades `Use judgment.` a las dos instrucciones y el compilador solo reconoce dos de las tres líneas, queda texto sin comprobar. Suspende el cálculo. Cualquier cifra de ahorro sobre cobertura parcial puede estar premiando una pérdida invisible.
2. **Fidelidad (y la trampa del denominador).** Compara tanto lo que se pierde como lo que se añade. Cambiar `may` por `must` convierte un permiso en obligación aunque el estado siga siendo `clear`. Eliminar la excepción falla en 1 de los 2 casos dentro de ámbito (50 %). Si mezclas dos borradores fuera de ámbito que sí coinciden como `outside`, el mismo fallo parece un **75 % de acierto** (3 de 4). Evalúa siempre los casos dentro de ámbito sin diluirlos con casos centinela.
3. **Hechos e instrucciones.** Borrar `The report is a PDF.` conserva intactas todas las decisiones sobre publicar, pero destruye información factual. Cada significado único debe contarse una sola vez junto con sus citas.

Solo después de superar los tres controles tiene sentido mirar la densidad. Con el permiso conservado, el documento mejora de forma verificable.

| Métrica                       | Original | Permiso conservado |
| ----------------------------- | -------: | -----------------: |
| Hechos por cada 100 tokens    |     4,17 |               4,55 |
| Instrucciones por 100 tokens  |     8,33 |               9,09 |
| Hechos por 100 caracteres     |     0,95 |               1,06 |
| Instrucciones por 100 caract. |     1,90 |               2,13 |

## Comprueba una edición con TypeScript

- `checkPromptEdit` compara una edición candidata contra la entrada original unidad por unidad en el mismo orden, ámbito, rango y rama de código. Verifica saltos de línea, marcadores de lista, modalidad, acción, condiciones, tiempo, frecuencia explícita y hechos exactos aprobados. Cualquier fragmento desconocido, excluido, hueco, repetición o aviso del programa bloquea la puntuación (`score: null`, `recommend: false`).
- `suggestShorterPrompt` ensaya una reducción determinista muy concreta —quitar una fórmula inicial de cortesía (`please` o `por favor`)— y solo devuelve la sugerencia si `checkPromptEdit` la recomienda.

Para ejecutar este ejemplo TypeScript necesitas el tokenizador (`gpt-tokenizer`) instalado en el proyecto donde lo corras.

```ts
import {
  checkPromptEdit,
  suggestShorterPrompt,
  type EditOptions,
  type Entry,
} from "@words-with-agents/prompts";
import { encode } from "gpt-tokenizer/encoding/o200k_base";

const fact = "The report is a PDF." as const;

const entry: Entry = {
  id: "review",
  kind: "prompt",
  holes: 0,
  source: { path: "review.txt", line: 1, column: 1 },
  text: `${fact}\nPlease read the draft.`,
};

const options: EditOptions = {
  facts: [fact],
  countTokens: (text: string) => encode(text).length,
};

const suggestion = suggestShorterPrompt(entry, options);
const droppedFact = checkPromptEdit(entry, "Read the draft.", options);

console.log(suggestion?.check);
console.log({ recommend: droppedFact.recommend, per100: droppedFact.score?.per100 });
```

Compara los dos resultados.

- `suggestion` quita `Please`, mantiene el hecho y la instrucción en el mismo orden y ahorra tokens. El campo `recommend` es `true`.
- `droppedFact` borra `The report is a PDF.`. Aunque la instrucción sobre leer el borrador sobrevive, la pérdida del hecho impide calcular densidad (`per100` es `null`) y devuelve `recommend: false`.

Ambas funciones devuelven resultados en memoria con texto privado para revisión local y **nunca escriben en ningún archivo**.

## Comprueba una fusión con la API actual

Si unes dos instrucciones en una, cambia el número de frases. `readPromptMeaning` y `comparePromptMeaning` permiten distinguir las citas de los significados únicos y comparar decisiones por caso. Para la prohibición y el permiso del editor, usa `checkPromptMerge`.

Añade el siguiente bloque al ejemplo anterior. Solo cambia el texto de la entrada. Declara qué autoridad tiene cada regla y en qué caso prevalece el permiso.

```ts
import { checkPromptMerge, type MergeOptions } from "@words-with-agents/prompts";

const report: Entry = {
  ...entry,
  text: [
    fact,
    "You must not publish the report.",
    "If the editor approves, you may publish the report.",
  ].join("\n"),
};

const policy: MergeOptions = {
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

if (merge) console.log(merge.check.saved, merge.recommend);
if (gap) console.log(gap.decisions.witnesses, gap.recommend);
```

Observa qué devuelve cada llamada.

- `merge` ensaya la plantilla local (`Do not publish the report by default, but you may if the editor approves.`), ahorra **2 tokens** (`merge.check.saved === 2`) y devuelve `recommend: true`.
- `gap` prueba la variante con `unless`. `gap.decisions.witnesses` señala la pérdida del permiso en el escenario `inside.true` (donde se deja un vacío) y devuelve `recommend: false`.
- Si una frase supera la gramática admitida, `checkPromptMerge` devuelve `null`. Una abstención deja la decisión abierta para revisión humana.

## Resultados del ensayo inicial (`35bc43b`)

Antes de ampliar la gramática de fusiones, se fijaron **92 casos de prueba** para medir tanto la capacidad de reconocer fusiones seguras como la resistencia ante cambios inseguros.

| Grupo de casos (total: 92) | Interpretados / detectados                            |                                                   Recomendados |
| -------------------------- | ----------------------------------------------------- | -------------------------------------------------------------: |
| 20 fusiones válidas        | Pasó de interpretar 8 a interpretar las **20**        | **16** (las otras 4 conservaban decisiones sin ahorrar tokens) |
| 72 cambios inseguros       | Encontró **20 contraejemplos** y se abstuvo en **52** |                                                          **0** |

En un segundo ensayo, **Astra 6.3** y **Astra 6.2** recibieron cuatro pares sintéticos cada uno.

- Las **8 respuestas libres** usaron `unless` y perdieron el permiso expreso.
- Las **8 respuestas guiadas** conservaron el permiso, pero generarlas costó **792 tokens** para ahorrar **8 tokens** en total.

Para esta estructura, prueba primero la plantilla local. La muestra sirve para probar el verificador y resulta insuficiente para clasificar modelos.

### ¿Basta la aprobación para obligar a publicar?

Un último par muestra por qué distinguir una condición necesaria de una obligación evita choques ocultos.

```text
Publish the draft only if approved.
If urgent, publish the draft.
```

| `approved` | `urgent` | `Publish the draft only if approved.`       | `If urgent, publish the draft.` | Resultado      |
| ---------- | -------- | ------------------------------------------- | ------------------------------- | -------------- |
| `false`    | `true`   | Prohíbe publicar (`mustNot`)                | Obliga a publicar (`must`)      | **Choque**     |
| `true`     | `false`  | No exige publicar (solo levanta el bloqueo) | Inactiva                        | Sin obligación |
| `true`     | `true`   | No bloquea                                  | Obliga a publicar (`must`)      | Publicar       |
| `false`    | `false`  | Prohíbe publicar (`mustNot`)                | Inactiva                        | No publicar    |

La urgencia sin aprobación hace chocar las dos instrucciones. Cuando hay aprobación pero no urgencia, la aprobación por sí sola **no exige** publicar. Doctor comprueba este patrón localmente cuando la frase usa un imperativo inglés conocido y una condición final simple.
