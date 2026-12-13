---
title: Distingue un permiso de una obligación
description: Construye un caso que permita decidir si una excepción conserva el permiso para publicar.
navigation.title: Permisos y conflictos
navigation.order: 3
---

El editor acaba de aprobar el informe. ¿Puede el agente publicarlo? ¿Incumple alguna regla si decide esperar? La segunda pregunta distingue un permiso de una obligación.

```text
You must not publish the report.
If the editor approves, you may publish the report.
```

Supón que el responsable de la política te confirma que la excepción prevalece. Sin aprobación rige la prohibición. Con aprobación se puede publicar o esperar. Escribe esas dos situaciones y añade un borrador fuera del ámbito para detectar si alguna regla se extiende demasiado.

## Declara la prioridad

```js
import { evaluate, leanCheck } from "@words-with-agents/prompts";

const policy = {
  action: "publish the report",
  scenarios: [
    { id: "pending", inScope: true },
    { id: "approved", inScope: true },
    { id: "draft", inScope: false },
  ],
  rules: [
    { id: "default", norm: "mustNot", rank: 1, cases: ["pending", "approved"] },
    { id: "editor", norm: "may", rank: 2, cases: ["approved"] },
  ],
};
console.table(evaluate(policy));
const proof = leanCheck(policy);
```

En `approved`, busca `editor` en `effective` y `default` en `suppressed`. La excepción gana solo donde coincide con la prohibición. Baja su prioridad a 1 y vuelve a evaluar. Ahora aparece `conflict`. El orden de las frases por sí solo no resuelve el choque.

## Cambia una sola cosa

| Prueba                                                   | Resultado esperado                                              |
| -------------------------------------------------------- | --------------------------------------------------------------- |
| Mantén la política original                              | `clear` en los dos casos de revisión y `outside` en el borrador |
| Elimina la excepción y limita la prohibición a `pending` | `gap` en `approved`. Falta el permiso explícito                 |
| Añade `draft` a los casos de la prohibición              | `leak` en el borrador. Una regla se aplica fuera de ámbito      |
| Sustituye `may` por `must` con prioridad 2               | Sigue saliendo `clear`, pero esperar ya incumple la regla       |

La cuarta modalidad, `needNot`, exime de un deber. Puede chocar con `must`, igual que un permiso expreso puede chocar con `mustNot`. Al comparar versiones revisa el estado **y** la modalidad que sobrevive.

## Comprueba que el caso sea posible

Si partes de prosa, `analyzeClauses` propone reglas y `analyzeConflicts` busca una combinación de condiciones que haga coincidir dos incompatibles. Revisa las condiciones que el analizador trata como independientes. En un ensayo en castellano, dos formas verbales del mismo hecho dieron lugar a dos variables. El aviso dependía de que hubiera y faltara el mismo permiso a la vez.

Las entradas se comprueban por separado salvo que declares un ámbito común. Si un grupo supera el límite de cálculo, `logic.limit` indica que se omitió. Por defecto se admiten hasta ocho condiciones independientes por grupo y también se limita el trabajo total.

## Comprueba el orden

```sh
printf '%s\n' 'Before publishing the report, review the report.' \
  'Before reviewing the report, publish the report.' | node dist/cli.js doctor -
```

Si ambos pasos ocurren una vez, cada uno tendría que suceder primero. Doctor señala `logic.cycle`. Una referencia temporal por sí sola tampoco obliga a ejecutar el paso mencionado.

`leanCheck` devuelve el código de una comprobación. Guárdalo en un archivo y ejecútalo con Lean para contrastar las decisiones. Para un ciclo, usa `cycleProof` con el ciclo de `analyzeProgram`. La prueba parte de las reglas, prioridades y casos que elegiste. La interpretación de las frases sigue en manos del autor.
