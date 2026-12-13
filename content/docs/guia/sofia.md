---
title: ¿Cuándo puede Sofía repetir una revisión?
description: Cambia una sola hipótesis para separar tres conflictos posibles de una contradicción inevitable.
navigation.title: El caso de Sofía
navigation.group: Guías
navigation.order: 7
---

En una guía real, los choques rara vez aparecen como dos líneas vecinas que dicen «publica» y «no publiques». Suelen esconderse en palabras que parecen claras hasta que cambia una circunstancia del encargo. Este capítulo recorre dos escenas ficticias para mostrar cómo separar una contradicción inevitable de un conflicto que solo nace bajo una hipótesis estricta.

## 1. El botón «Continuar» pasa a «Descargar PDF»

Un botón de la interfaz dice «Continuar». Cicerón, el especialista que revisa si la pantalla se entiende, advierte que nadie sabe qué ocurrirá al pulsarlo. Kondo ayuda a quitar texto redundante y el botón pasa a decir «Descargar PDF».

**¿Queda claro qué archivo se descargará?**

¿Puede Sofía pedirle a Cicerón que vuelva a mirar la pantalla?

### 1. Separa dos acciones que suelen mezclarse

Una segunda revisión puede aprovechar la carga anterior. Si hace falta cargar otra vez al especialista, la duración de la pasada decide si se supera el límite.

```mermaid
flowchart TD
  A["Segunda carga"] --> B{"¿Misma pasada?"}
  B -->|Sí| C["Supera el límite"]
  B -->|No| D["Carga inicial"]
```

Si Cicerón sigue disponible, puede revisar el cambio sin otra carga. El dilema aparece únicamente si se cumplen tres condiciones a la vez.

1. El especialista ya no está disponible y volver a consultarlo exige **cargarlo de nuevo**.
2. La guía **exige** revisar el cambio tras editar el botón.
3. La restricción de carga y la exigencia de revisión tienen la **misma prioridad** (`rank: 1`).

### 2. Cambia una sola hipótesis — ¿cuánto dura una pasada?

Mantén fijas esas tres condiciones y cambia únicamente el significado de «una pasada».

- En `whole-task`, una pasada abarca todo el encargo de principio a fin. El límite de carga sigue bloqueando la segunda carga.
- En `per-version`, cada versión nueva del cambio abre una pasada nueva. El límite de la pasada anterior ya no bloquea la carga.

Compruébalo con `evaluate` usando exactamente la misma estructura de [Permisos y conflictos](/docs/guia/decisiones).

```ts
import { evaluate, type Decision, type Policy } from "@words-with-agents/prompts";

const policy = {
  action: "load the same specialist again",
  scenarios: [
    { id: "whole-task", inScope: true },
    { id: "per-version", inScope: true },
  ],
  rules: [
    { id: "load-limit", norm: "mustNot", rank: 1, cases: ["whole-task"] },
    { id: "review-change", norm: "must", rank: 1, cases: ["whole-task", "per-version"] },
  ],
} as const satisfies Policy;

const decisions: Decision[] = evaluate(policy);
console.table(decisions);
```

Observa el resultado en cada escenario.

| Escenario     | Reglas activas                 | Estado     | Consecuencia                                                    |
| ------------- | ------------------------------ | ---------- | --------------------------------------------------------------- |
| `whole-task`  | `load-limit` + `review-change` | `conflict` | Cargar al especialista es obligatorio y está prohibido a la vez |
| `per-version` | `review-change`                | `clear`    | La nueva versión abre una pasada nueva y el bloqueo desaparece  |

Aquí hemos escrito a mano las dos interpretaciones. Antes de editar la guía, pregunta al autor qué hecho hace que el contador vuelva a cero.

### 3. Cuando lo que cambia es la pregunta (Hegel)

En el caso de Hegel cambia **la pregunta que recibe el especialista**.

- Antes de programar, interesa saber cómo generan archivos las demás pantallas del proyecto.
- Después de programar, toca comprobar si el cambio real reutiliza ese código.

La segunda pregunta solo puede responderse una vez escrito el cambio. Prohibir volver a consultar al especialista impediría verificar la segunda pregunta o forzaría a omitir la primera. Si el verdadero objetivo del límite es evitar trabajo repetido sin bloquear preguntas nuevas ni versiones nuevas, una redacción explícita elimina la ambigüedad.

```text
Do not repeat a review of the same version for the same question.
If the version or the question changes, you may ask the specialist again.
```

## 2. La descarga ya funciona

Imagina ahora otro momento del mismo encargo. El usuario pidió poder descargar el informe y dejó la optimización para otro día. Pruebas el cambio y se abre el PDF correcto.

En la guía hay una tabla que presenta el orden habitual de las fases. **¿Qué significa esa fila de la tabla?**

| Lectura de la tabla                            | Qué haría el agente ahora                                           | Resultado respecto al encargo  |
| ---------------------------------------------- | ------------------------------------------------------------------- | ------------------------------ |
| Obliga a completar todas las fases de la tabla | Seguiría optimizando aunque el usuario pidió parar tras la descarga | Choque por alcance del encargo |
| Solo fija el orden entre las fases solicitadas | Verifica la descarga del PDF y se detiene                           | Sin conflicto                  |

Si la intención es la segunda, dilo de forma explícita y separa orden de alcance.

```text
Follow the listed order for the requested phases.
If the user only asked for a working download, verify it and stop.
```

### No toda excepción es un conflicto

Reservar al usuario el inicio de una tarea concreta es totalmente compatible con una regla general de carga siempre que esa tarea quede excluida expresamente de la regla general. Usa este caso como control. Si el analizador señala una contradicción, revisa si ha tenido en cuenta la excepción.

## Qué encontró Doctor en la revisión de referencia

Estas mediciones pertenecen a la revisión histórica de Sofía (`a4702de`). La biblioteca ha cambiado desde ese ensayo.

| Herramienta / revisión                 | Qué leyó                                                | Resultado observado                                                                                             |
| -------------------------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Doctor en la base `ccb96fc`            | Separó descripción, cuerpo y guía de fases de `a4702de` | **0 directivas, 111 fragmentos pendientes (`unresolved`) y 38 excluidos (`excluded`)**                          |
| `audit` en la base `ccb96fc`           | Análisis alternativo por cláusulas                      | Reconoció **1 instrucción**, sin pareja para comparar                                                           |
| Verificación documentada con `fa90a03` | **14 casos preparados a mano** comprobados con Lean     | **3 choques** (dos por repetición y uno por alcance del encargo), todos dependientes de la lectura más estricta |

¿Por qué Doctor devolvió cero conflictos en `ccb96fc`? Por la misma razón que viste en el [Primer diagnóstico](/docs/guia/doctor).

1. La restricción de carga quedó en `unresolved` (pendiente de interpretación).
2. La fila de la tabla de fases quedó en `excluded`.
3. Juntar descripción, cuerpo y guía de fases en un ámbito común no recuperó las instrucciones que el compilador no había podido leer.

Las escenas del botón y del PDF sirven para ilustrar la lógica del problema. No se ejecutó la skill para observar la conducta real de los especialistas.

## Compruébalo hoy con Doctor

Prueba primero un caso en el que el texto da los dos datos necesarios. El límite es una carga por pasada y hay dos cargas en la pasada A.

```sh
printf '%s\n' 'Load Ada at most once per pass.' 'Load Ada twice in pass A.' | node dist/cli.js doctor --semantics -
```

Busca `semantic.frequencyConflict`. Sustituye la segunda línea por `Load Ada once in pass A and once in pass B.` y repite el comando. El total sigue siendo dos. Ahora cada pasada respeta su límite. Verás `semantics.conflicts: 0` y también un aviso `compiler.review`. El análisis de frecuencia reconoce las dos pasadas aunque el compilador general deje pendiente la frase compuesta.

### Cuando una tabla dice «otra vez»

En esta versión del ejemplo, la tabla solo dice que Ada vuelve a intervenir. Primero comprueba qué sucede sin identificarla. Después confirma que Ada es la revisora a la que se refiere el límite.

```ts
import {
  doctor,
  scan,
  analyzeInterpretations,
  compilePassages,
  readInstructionTables,
  interpretationStatus,
} from "@words-with-agents/prompts";
const files = [
  {
    path: "review.md",
    text: `Do not load the same reviewer twice per pass.

| Request | Starts at | Usual order |
| --- | --- | --- |
| New draft | 1 | Ada on the draft, edit, then Ada again |`,
  },
];
const [entry] = scan(files).entries;
const bindings = [{ scope: entry.id, actor: "Ada", action: "load", object: "reviewer" }];
for (const options of [{}, { bindings }])
  console.log(doctor(files, { semantics: options }).diagnostics.map((d) => d.code));
const [pair] = analyzeInterpretations(compilePassages(entry), readInstructionTables(entry), {
  bindings,
});
console.log(interpretationStatus(pair));
for (const pass of ["same", "different"] as const) {
  console.log(pass, interpretationStatus(pair, { sequence: "binding", load: "fresh", pass }));
}
```

La primera llamada a `doctor` devuelve `semantic.missingBinding`. La segunda devuelve `semantic.interpretationSensitive`. Identificar a Ada aclara a quién se aplica el límite. Aún hay que decidir si el orden habitual obliga a repetir la revisión, si hace falta volver a cargarla y cuándo empieza otra pasada.

| Hipótesis en `interpretationStatus`                                          | Resultado              |
| ---------------------------------------------------------------------------- | ---------------------- |
| Dejamos las tres preguntas abiertas                                          | `undetermined`         |
| La segunda intervención es obligatoria y exige otra carga en la misma pasada | `conditional_conflict` |
| Todo sigue igual salvo que cambia la pasada                                  | `compatible`           |

La diferencia entre `conflict` en la política manual y `conditional_conflict` aquí importa. La primera política ya daba por ciertas las hipótesis. En la tabla, el conflicto depende de que el autor las confirme. Las dos redacciones de este capítulo son propuestas para discutir con él.
