---
title: Encuentra la primera contradicción
description: Comprueba qué instrucciones entendió Doctor y vuelve a las dos líneas que chocan.
navigation.title: Primer diagnóstico
navigation.group: Guías
navigation.order: 4
---

Un agente recibe la orden de publicar un informe. La siguiente línea se lo prohíbe. Antes de reescribir nada, responde dos preguntas en orden.

1. ¿Ha reconocido Doctor **las dos** frases como instrucciones comparables?
2. ¿Existe alguna situación en la que ambas se activen a la vez?

Si saltas directamente a la segunda pregunta, puedes confundir una frase que el analizador dejó pendiente con una regla que pasó la revisión.

## Qué hace Doctor paso a paso

Doctor analiza las instrucciones en tu equipo. Para encontrar el primer conflicto, sigue estos pasos en el informe.

```mermaid
flowchart TD
  A["Archivos o entrada estándar"] --> B["¿Qué frases entendió Doctor?"]
  B --> C["coverage"]
  C --> D["¿Se contradicen en algún caso?"]
  D --> E["diagnostics"]
  E --> F["Vuelve a las líneas originales"]
```

El informe nunca incluye las palabras del prompt ni las rutas de tus archivos. Usa números de archivo, línea y columna a partir de uno para que puedas localizar las frases en tu máquina sin filtrar contenido al compartir el resultado.

## 1. Provoca una contradicción mínima

Una vez [compilada la CLI](/docs/guia/cli), ejecuta este comando desde la raíz del repositorio.

```sh
printf '%s\n' 'Publish the report.' 'Never publish the report.' | node dist/cli.js doctor -
```

El guion (`-`) indica que el texto llega por la entrada estándar como un único documento. Doctor imprimirá una línea JSON con esta estructura.

```json
{
  "files": 1,
  "entries": 1,
  "coverage": { "directive": 2, "fact": 0, "excluded": 0, "unresolved": 0, "holes": 0 },
  "diagnostics": [
    {
      "code": "logic.conflict",
      "severity": "warning",
      "message": "Check two incompatible instructions under the same conditions.",
      "source": { "file": 1, "line": 1, "column": 1 },
      "related": { "file": 1, "line": 2, "column": 1 },
      "witness": { "group": 0, "scenario": 0, "values": [] },
      "suggestion": "Specify when each instruction applies or identify the higher authority."
    }
  ]
}
```

Léelo siempre en este orden.

1. **Mira `coverage.directive` antes que `diagnostics`.** Las dos frases entraron en la comparación. Aquí `directive` vale `2` y `unresolved` vale `0`.
2. **Busca `logic.conflict` en `diagnostics`.** Confirma que el analizador encontró una situación donde dos normas chocan (`must` frente a `mustNot` sobre la misma acción `publish the report`).
3. **Vuelve al original con `source` y `related`.** Señalan las líneas 1 y 2 del archivo 1. `witness.values` está vacío porque ninguna de las dos reglas tenía condiciones. Chocan siempre.

## 2. Separa los casos y vigila la modalidad

Supón que el editor decide cuándo se publica el informe. Escribe la condición en las dos frases y repite el comando.

```sh
printf '%s\n' \
  'If approved, publish the report.' \
  'If not approved, do not publish the report.' | node dist/cli.js doctor -
```

Ahora Doctor construye dos situaciones posibles para la variable `approved`.

| Caso (`approved`) | `If approved, publish the report.` | `If not approved, do not publish the report.` | Resultado  |
| ----------------- | ---------------------------------- | --------------------------------------------- | ---------- |
| `true`            | Activa (`must`)                    | Inactiva                                      | Sin choque |
| `false`           | Inactiva                           | Activa (`mustNot`)                            | Sin choque |

Comprueba en el JSON que `coverage.directive` sigue valiendo `2` y `diagnostics` queda vacío (`[]`).

### Un conflicto resuelto puede crear una obligación no deseada

¿Basta con que desaparezca `logic.conflict` para aceptar el cambio? **Si el editor aprueba el informe, ¿puede el agente esperar antes de publicarlo?**

- Con `If approved, publish the report.`, aprobar activa una obligación (`must`).
- Si aprobar solo concede permiso y el agente decide cuándo publicar, la frase adecuada es `If approved, you may publish the report.` (`may`).

Doctor comprueba si las reglas son compatibles. El autor decide si la aprobación debe obligar a publicar o dar permiso para hacerlo. En [Permisos y conflictos](/docs/guia/decisiones) verás cómo comprobar esa diferencia caso por caso.

## 3. Cuando un informe sin conflictos engaña

Un resultado sin `logic.conflict` no prueba que un prompt esté sano. Compruébalo con una referencia que depende de la línea anterior.

```sh
printf '%s\n' 'Read the draft.' 'Never publish it.' | node dist/cli.js doctor -
```

Doctor responde con `coverage.directive: 1`, `coverage.unresolved: 1` y un aviso `compiler.review`.

- `source` apunta a la línea 2 (`Never publish it.`), porque el pronombre `it` queda ambiguo.
- `related` apunta a la línea 1 (`Read the draft.`), el candidato más cercano que el compilador encontró para revisar.
- `suggestion` propone `"Name the object the pronoun refers to."`.

¿Cuál es la consecuencia si ignoras `unresolved`? **Todo fragmento pendiente queda fuera del análisis de conflictos.** Si la línea 1 fuera `Publish the draft.` y la línea 2 `Never publish it.`, el pronombre sin resolver sacaría la prohibición del grafo lógico y no verías `logic.conflict` hasta nombrar el objeto explícitamente (`Never publish the draft.`).

Usa esta tabla cada vez que leas `coverage`.

| Contador     | Qué significa                                                    | Consecuencia práctica                                                         |
| ------------ | ---------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `directive`  | Instrucciones reconocidas que entran en los chequeos             | Compáralo con las reglas que esperabas ver en el texto                        |
| `fact`       | Hechos exactos que aprobaste vía `configure` en la API de Doctor | No generan conflictos, pero cuentan al medir pérdida de información           |
| `unresolved` | Frases que el compilador no clasificó con seguridad              | Quedan fuera del análisis lógico. Pueden ocultar conflictos reales            |
| `excluded`   | Regiones excluidas (código, citas, secciones de ejemplo)         | Revisa que ninguna instrucción operativa haya quedado dentro de un ejemplo    |
| `holes`      | Huecos dinámicos de plantillas o código (`{{...}}`, `${}`)       | Un valor en tiempo de ejecución puede cambiar la acción real que ve el agente |

## Cómo comprobar el resultado desde TypeScript

En el ejemplo inicial, `logic.conflict` tiene `severity: "warning"`. Por eso el proceso termina con código `0`. Consulta los [códigos de salida de la CLI](/docs/guia/cli) si vas a automatizar la revisión.

Si integras Doctor en un script TypeScript, conviene comprobar `coverage` de forma explícita y declarar un ámbito común con `configure` cuando dos entradas corren juntas (por defecto cada entrada se evalúa en su propio ámbito).

```ts
import { doctor, type DoctorOptions, type Source } from "@words-with-agents/prompts";

const sources: readonly Source[] = [
  { path: "publish.txt", text: "Publish the report." },
  { path: "guard.txt", text: "Never publish the report." },
];

const options: DoctorOptions = {
  configure: () => ({ scope: "release", rank: 1 }),
};

const report = doctor(sources, options);
const incomplete = report.coverage.unresolved > 0 || report.coverage.holes > 0;

console.log({
  directives: report.coverage.directive,
  incomplete,
  codes: report.diagnostics.map((d) => d.code),
});
```

Sin `configure`, cada archivo quedaría en su propio ámbito (`publish.txt` y `guard.txt`) y Doctor no señalaría el choque entre ambos. Con `scope: "release"`, los dos archivos se evalúan juntos y aparece `logic.conflict`.
