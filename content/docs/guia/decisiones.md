---
title: Distingue un permiso de una obligación
description: Construye un caso que permita decidir si una excepción conserva el permiso para publicar.
navigation.title: Permisos y conflictos
navigation.group: Guías
navigation.order: 6
---

El editor acaba de aprobar el informe. Hazte dos preguntas antes de escribir una sola línea de código.

1. ¿Puede el agente publicarlo?
2. ¿Incumple alguna regla si decide esperar?

La primera pregunta admite la misma respuesta («sí») tanto con un permiso como con una obligación. **Solo la segunda pregunta separa `may` de `must`.**

```text
You must not publish the report.
If the editor approves, you may publish the report.
```

Supón que el responsable de la política confirma que la excepción del editor prevalece sobre la prohibición general. Sin aprobación, publicar está prohibido. Con aprobación, el agente puede publicar **o** esperar. Para comprobar que esa lógica aguanta futuras ediciones, modelamos los casos relevantes y añadimos además un borrador fuera de ámbito que actúe como centinela si alguna regla se aplica donde no debe.

## Las cuatro modalidades y qué choca con qué

Cada política describe una acción. Las líneas unen modalidades incompatibles cuando coinciden en el mismo caso y con la misma prioridad.

```mermaid
flowchart TD
  A["must"] --- B["mustNot"]
  A --- C["needNot"]
  B --- D["may"]
```

| Modalidad | Significado operativo              | Choca con            | ¿Esperar incumple? |
| --------- | ---------------------------------- | -------------------- | ------------------ |
| `must`    | Obligación de ejecutar la acción   | `mustNot`, `needNot` | Sí                 |
| `mustNot` | Prohibición de ejecutar la acción  | `must`, `may`        | No                 |
| `may`     | Permiso expreso para ejecutarla    | `mustNot`            | No                 |
| `needNot` | Exención expresa de una obligación | `must`               | No                 |

**El silencio no crea ni permiso (`may`) ni exención (`needNot`).** Si ninguna regla cubre un escenario dentro del ámbito, el resultado no es «permitido», sino un vacío (`gap`).

## 1. Declara los casos, el ámbito y la prioridad

```ts
import { evaluate, leanCheck, type Decision, type Policy } from "@words-with-agents/prompts";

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
} as const satisfies Policy;

const decisions: Decision[] = evaluate(policy);
console.table(decisions);

const proof: string = leanCheck(policy);
```

Veamos paso a paso qué calcula `evaluate(policy)` para cada escenario.

1. Reúne las reglas **activas** (`active`), aquellas cuyo `cases` incluye el escenario.
2. Descarta una regla activa si existe otra regla activa con **`rank` estrictamente mayor** cuya modalidad **choque** con ella. Las descartadas pasan a `suppressed`. Las demás quedan en `effective`.
3. Comprueba si entre las reglas de `effective` queda algún par que choque (`conflicts`).
4. Asigna un estado final:
   - Si `inScope: false`: `outside` si no hubo reglas activas, o `leak` si alguna regla se coló fuera de ámbito.
   - Si `inScope: true`: `conflict` si hay choques supervivientes, `clear` si queda al menos una regla efectiva compatible, o `gap` si no quedó ninguna.

En `approved`, `editor` (`may`, `rank: 2`) choca con `default` (`mustNot`, `rank: 1`) y tiene prioridad superior. Por eso `editor` aparece en `effective` y `default` pasa a `suppressed`. La excepción solo derrota a la prohibición en el caso compartido (`approved`). En `pending` la prohibición sigue intacta.

### El orden de las frases no resuelve un empate

Baja `rank` de `editor` de `2` a `1` y vuelve a evaluar. Aunque `editor` aparezca después en el arreglo —o al final de un documento—, ahora aparece `conflict` en `approved`. La librería nunca asume que «lo último que se escribió manda»: si una excepción debe prevalecer, la autoridad tiene que declararse explícitamente.

## 2. Cambia una sola cosa y observa la consecuencia

Partiendo de la política anterior, altera una sola pieza cada vez para comprobar cómo responde el modelo.

| Cambio introducido                                          | Resultado en `evaluate`                                  | Qué demuestra                                                 |
| ----------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------- |
| Política original                                           | `clear` en `pending` y `approved` y `outside` en `draft` | Cobertura completa dentro de ámbito y silencio fuera de él    |
| Baja el `rank` de `editor` a `1`                            | `conflict` en `approved`                                 | Sin jerarquía declarada, permiso y prohibición chocan         |
| Elimina `editor` y limita `default` a `["pending"]`         | `gap` en `approved`                                      | Quitar la prohibición deja un vacío. Falta el permiso expreso |
| Añade `"draft"` a `cases` de `default`                      | `leak` en `draft`                                        | Una regla se está aplicando fuera de su ámbito declarado      |
| Cambia `norm` de `editor` de `"may"` a `"must"` (`rank: 2`) | Sigue saliendo `clear` en `pending` y `approved`         | La política es coherente, pero esperar ya incumple            |

La última fila explica por qué nunca basta con comprobar `status === "clear"` al revisar una edición. Hay que comparar **el estado y las modalidades efectivas**. Añade este bloque al de `policy`. La función `comparePolicies` detecta el cambio incluso si cambian los identificadores de las reglas.

```ts
import { comparePolicies } from "@words-with-agents/prompts";

const stricter = {
  ...policy,
  rules: [
    { id: "default", norm: "mustNot", rank: 1, cases: ["pending", "approved"] },
    { id: "editor", norm: "must", rank: 2, cases: ["approved"] },
  ],
} as const satisfies Policy;

console.table(comparePolicies(policy, stricter));
// In "approved": expected = ["clear", "may"], observed = ["clear", "must"]
```

## 3. De la prosa a las tablas de verdad (y sus falsos positivos)

Cuando no escribes la política a mano sino que partes de prosa, `analyzeClauses` extrae cláusulas candidatas y `analyzeConflicts` agrupa las que comparten ámbito y acción normalizada, construye una tabla de verdad con todas las combinaciones de sus condiciones y busca un testigo (`witness`) donde dos reglas choquen.

```ts
import {
  analyzeClauses,
  analyzeConflicts,
  conflictProof,
  type Entry,
} from "@words-with-agents/prompts";

const entry: Entry = {
  id: "release-guide",
  kind: "instructions",
  holes: 0,
  source: { path: "guide.md", line: 1, column: 1 },
  text: "If approved, publish the report.\nNever publish the report unless ready.",
};

const { clauses } = analyzeClauses(entry);
const { groups, diagnostics } = analyzeConflicts(clauses);

for (const diagnostic of diagnostics) {
  if (!diagnostic.witness) continue;
  const group = groups[diagnostic.witness.group];
  const proof = conflictProof(group);
  console.log({
    atoms: group.atoms,
    values: diagnostic.witness.values,
    hasTheorem: proof.includes("theorem"),
  });
}
```

Aquí el conflicto aparece cuando `approved` es `true` y `ready` es `false`. Los booleanos de `witness.values` siguen el mismo orden que `groups[group].atoms`, donde cada átomo señala a `clauses[clause].conditions[condition]` (índices desde cero).

### Dos frases para el mismo hecho

`analyzeConflicts` supone que átomos escritos de manera distinta varían de forma independiente. En un ensayo en castellano, dos formas verbales distintas del mismo hecho produjeron dos variables separadas. El testigo del conflicto exigía que existiera y faltara el mismo permiso a la vez.

Antes de aceptar un `logic.conflict` surgido de prosa, comprueba siempre si la combinación de `witness.values` es realmente posible en tu dominio.

Recuerda además tres reglas de alcance y límites.

- Por defecto, cada entrada se evalúa por separado. Pasa `scope` y `rank` en `ConflictOptions` si quieres cruzar entradas que corren juntas.
- El análisis admite hasta **8 átomos independientes** por grupo (`maxAtoms`) y un presupuesto total de trabajo de `scenarioCount * ruleCount ** 2 <= 65536`. Si un grupo excede el límite, se omite por completo y emite `logic.limit`. El resultado queda pendiente.
- `logic.duplicate` señala reglas repetidas con la misma aplicabilidad y rango. El aviso `logic.impossible` marca una cláusula cuyas condiciones nunca pueden cumplirse a la vez.

## 4. Comprueba el orden de los pasos

Dos instrucciones pueden ser compatibles en modalidad y aun así resultar imposibles en el tiempo.

```sh
printf '%s\n' \
  'Before publishing the report, review the report.' \
  'Before reviewing the report, publish the report.' | node dist/cli.js doctor -
```

Si ambos pasos ocurren una vez, las desigualdades `time(review) < time(publish)` y `time(publish) < time(review)` forman un ciclo imposible. Doctor emite `logic.cycle`.

En TypeScript puedes inspeccionar el ciclo y generar su prueba con `compilePrompt`, `analyzeProgram` y `cycleProof`.

```ts
import { analyzeProgram, compilePrompt, cycleProof, type Entry } from "@words-with-agents/prompts";

const entry: Entry = {
  id: "order-check",
  kind: "prompt",
  holes: 0,
  source: { path: "guide.md", line: 1, column: 1 },
  text: [
    "Before publishing the report, review the report.",
    "Before reviewing the report, publish the report.",
  ].join("\n"),
};

const { nodes } = compilePrompt(entry);
const { cycles, diagnostics } = analyzeProgram(nodes);

if (cycles.length > 0) {
  const proof = cycleProof(cycles[0]);
  console.log(diagnostics[0].code, proof.includes("Nat.lt_irrefl"));
}
```

Tres matices evitan falsas alarmas al leer resultados temporales.

1. **Referenciar una acción no la hace obligatoria.** `Before publishing the report, review the report.` exige revisar si se publica. Por sí sola no ordena publicar.
2. **Solo las obligaciones con `before` o `after` sobre acciones reconocidas entran al grafo estricto.** Los eventos opacos (`event: true`), `until`, permisos y prohibiciones con tiempo emiten `logic.temporal` para revisión manual.
3. **Las prioridades también bloquean ciclos.** Una prohibición (`mustNot`) de mayor rango sobre cualquiera de los dos pasos, una exención (`needNot`) sobre la acción ordenada o un orden inverso de mayor rango pueden desactivar un paso del ciclo bajo las condiciones donde se aplican.

## Qué verifica Lean (y qué sigue siendo tuyo)

`leanCheck(policy)`, `conflictProof(group)` y `cycleProof(cycle)` devuelven el código de un archivo `.lean` autónomo. Usan índices numéricos, banderas y teoremas que se comprueban con `decide` o `Nat.lt_irrefl`. Puedes guardar esa cadena en un archivo `.lean` y ejecutar Lean en tu máquina (o verificar testigos en un navegador mediante `checkLeanWasm` del punto de entrada `@words-with-agents/prompts/wasm`, aportando tu propio worker de Lean).

Al ejecutar la prueba, Lean verifica las decisiones o la imposibilidad del ciclo dadas las reglas, las prioridades y los casos que elegiste. El autor sigue teniendo que confirmar la interpretación de cada frase y si falta algún caso importante.
