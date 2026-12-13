---
title: Revisa un proyecto sin exponer los textos
description: Elige el informe adecuado, localiza lo que quedó pendiente y decide qué datos pueden salir del equipo.
navigation.title: Auditoría privada
navigation.group: Guías
navigation.order: 9
---

Alguien te envía un informe JSON con cero conflictos y da por revisado el repositorio. Antes de aceptar ese resultado, haz dos preguntas.

1. **¿Cuántas frases pudo comparar realmente el analizador?** Un cero sobre cero directivas no demuestra nada.
2. **¿Qué información salió —o podría salir— de tu equipo durante la revisión?**

Los cuatro subcomandos privados del CLI están pensados para trabajar en local y emitir informes JSON sin texto ni rutas. Usan números de archivo o turno, línea y columna a partir de uno, y omiten tanto el texto original como las rutas del sistema de archivos. Conserva siempre los originales en la máquina donde ejecutaste la auditoría.

## 1. Elige el comando según lo que quieras revisar

Ejecuta cada subcomando desde la raíz del proyecto compilado pasando tus archivos explícitamente.

```sh
node dist/cli.js doctor AGENTS.md package.json
node dist/cli.js audit --inventory paths.txt --complete skills/*/SKILL.md
node dist/cli.js turns < conversation.jsonl
node dist/cli.js compare original.md revision.md
```

Cada entrada responde a un problema distinto y tiene sus propios límites y contraejemplos.

| Subcomando | Entrada principal                             | Qué comprueba                                                          | Trampa habitual                                                              |
| ---------- | --------------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `doctor`   | Prompts, guías (`AGENTS.md`) y `package.json` | Cobertura, conflictos, ciclos temporales y `guide.packageManager`      | No busca `package.json` en directorios superiores. Hay que pasar ambos       |
| `audit`    | Colecciones de `SKILL.md` y guías             | Cláusulas, conflictos, enlaces/recursos locales, bytes y repeticiones  | Usar `--complete` con un inventario parcial genera falsos errores de archivo |
| `turns`    | Historial JSONL cronológico por stdin         | Referencias sin contexto, correcciones y cambios de permiso en el hilo | La cercanía entre dos mensajes nunca otorga autorización                     |
| `compare`  | Dos versiones de un prompt (+ `--tokens`)     | Cambios de modalidad, orden de pasos numerados, cobertura y densidad   | Sin `--tokens` o con cobertura incompleta, `score` queda `null`              |

### Detalles clave de cada subcomando

- **Guías y manifiesto (`doctor`).** Si `AGENTS.md` o `CLAUDE.md` fija una versión exacta del gestor de paquetes (por ejemplo, `Package manager: pnpm 10.15.0`) y el `package.json` del mismo directorio fija otra en `packageManager`, aparece `guide.packageManager` con `source` en la guía y `related` en el manifiesto. Reconoce npm, pnpm, Yarn y Bun, omite rangos y prereleases, y nunca busca en carpetas superiores ni ejecuta comandos.
- **Colecciones de skills (`audit`).** Escribe en `paths.txt` una ruta por línea relativa a la misma raíz que los argumentos. Usa `--complete` **únicamente** cuando los archivos entregados más el inventario cubran todos los destinos locales posibles (incluidos directorios enlazados). Sin `--complete`, las referencias ausentes quedan como `unchecked` en vez de marcarse como error. El analizador nunca abre enlaces, no consulta URLs. Solo mide en bytes UTF-8 los archivos entregados (alcance potencial, no tokens reales) y detecta repeticiones entre skills a partir de 80 caracteres de prosa.
- **Conversaciones (`turns`).** Entrega un objeto JSON por línea en orden cronológico con `thread`, `role` y `text` (y conserva `createdBy` y `creationSource` si los tienes. Solo cuentan mensajes humanos de `user` y se recortan bloques añadidos de entorno o skills). `turn.reference` señala una referencia inicial sin historial previo; `turn.revision` enlaza una corrección explícita al turno humano anterior (el objetivo real puede ser más antiguo). El aviso `turn.permission` compara cláusulas equivalentes en el mismo hilo. La etiqueta `role` por sí sola no autentica al remitente, y ningún aviso decide qué acción queda autorizada.
- **Versiones (`compare`).** Detecta si una edición endurece un permiso hasta convertirlo en obligación (`revision.strengthened`), reordena pasos numerados o pierde unidades. Añade `--tokens` con el recuento real de la segunda versión si quieres solicitar puntuación.

### Qué muestra cada salida

| Superficie                                           | ¿Muestra texto original? | ¿Muestra rutas de archivo? |
| ---------------------------------------------------- | ------------------------ | -------------------------- |
| `doctor`, `audit`, `turns`, `compare` (CLI JSON)     | No                       | No (solo números desde 1)  |
| Invocación directa `node dist/cli.js <archivos...>`  | No                       | **Sí**                     |
| API en memoria (`scan`, `compilePrompt`, `audit`...) | **Sí** (en objetos)      | **Sí**                     |

Trata el catálogo en memoria como material privado y evita volcarlo en registros o respuestas compartidas.

## 2. Vuelve a lo que quedó fuera

En `audit` y `turns`, el bloque `review` recoge indicios de instrucciones que quedaron sin clasificar en prosa literal. `items` muestra hasta **20 ubicaciones** ordenadas dando prioridad a las restricciones (y después condiciones, referencias temporales y órdenes enlazadas), mientras que `total` y `counts` cubren todos los indicios encontrados. Usa el número de archivo o turno, línea y columna para volver al original y leer cada frase junto con su encabezado, sus ejemplos y sus excepciones cercanas.

### Las siete lecturas para decidir qué conservar (`reviewWays` y `qualityRule`)

Cuando editas o acortas un documento, no todas las frases tienen el mismo peso. Puedes anotar una misma frase con varias lecturas humanas mediante `reviewWays` e incorporar la comprobación a Doctor con `qualityRule`.

Imagina un cartel de puerta que suele mostrar el horario en una sola línea, salvo el martes que necesita dos líneas.

| Lectura (`way`)       | Pregunta que te obliga a responder                                     | Qué campo comprueba `reviewWays`                                             |
| --------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `essence`             | ¿Qué información tiene que seguir viendo el lector tras editar?        | Anotación explícita en el nodo                                               |
| `accident`            | ¿Qué detalle (por ejemplo, el color) puede cambiar sin afectar al fin? | Anotación explícita en el nodo                                               |
| `potency`             | ¿Es solo una posibilidad («cabría en una línea») o ya está probado?    | Mantiene la posibilidad separada de la observación                           |
| `act`                 | ¿En qué observación concreta se vio que funciona?                      | Al menos una entrada en `evidence`                                           |
| `habit`               | ¿Qué **dos trabajos distintos** respaldan que sea habitual?            | Al menos dos entradas distintas en `evidence`                                |
| `law`                 | ¿Quién exige una línea y para qué ámbito de carteles?                  | `authority` y `scope` no vacíos                                              |
| `prudentialException` | ¿Qué regla admite dos líneas el martes, por qué y con qué aprobación?  | Enlace `law` a un nodo con ley completa, `case`, `reason` y `approved: true` |

El siguiente ejemplo TypeScript pasa esas anotaciones a Doctor y deja deliberadamente sin `approved: true` la excepción del martes.

```ts
import { doctor, qualityRule, type PromptReading, type Source } from "@words-with-agents/prompts";

const readings = [
  { node: 0, way: "law", authority: "owner", scope: "door sign" },
  { node: 1, way: "accident" },
  { node: 1, way: "prudentialException", law: 0, case: "Tuesday", reason: "break" },
] as const satisfies readonly PromptReading[];

const rule = qualityRule(
  () => readings,
  (summary) => console.log(summary.counts, summary.findings),
);

const sources: readonly Source[] = [
  { path: "sign.txt", text: "Use one line. Show Tuesday on two lines." },
];

const report = doctor(sources, { rules: [rule] });
console.log(report.diagnostics);
```

`summary.findings` emite `{ node: 1, code: "ways.prudentialException" }` y Doctor añade un aviso `doctor.rule` apuntando a la segunda frase (sin filtrar texto ni rutas en el JSON).

La librería verifica que rellenaste los campos de evidencia. **Tú valoras si esa evidencia es creíble.** Anotar una costumbre observada como `habit` nunca la convierte en una norma con autoridad ni altera su `rank`.

## 3. Qué recibe un modelo

Todo el diagnóstico local (`doctor`, `audit`, `turns`, `compare`, `evaluate`, `leanCheck`) funciona **sin ningún proveedor externo**. Si auditas una skill privada que no debe salir de tu máquina, termina aquí y contrasta las interpretaciones a mano con `evaluate`.

Si trabajas con material autorizado para enviarse a un proveedor, distingue con precisión el alcance de las funciones asistidas.

| Función            | Qué texto puede salir hacia tu adaptador `provide`                                                                                                                                                                 | Límite / alcance                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `proposeDirective` | **Una sola frase independiente seleccionada** (`independent: true`, sin guardas heredadas, pronombres ni huecos)                                                                                                   | Máximo 4.096 unidades UTF-16 por selección y por respuesta JSON                                  |
| `readSkill`        | En la fase `plan`, **toda la entrada seleccionada** (incluidos código y ejemplos). En `classify` y `propose`, el fragmento más hasta 2.048 unidades UTF-16 de contexto (hasta 512 de encabezados/listas ancestros) | Descripción y cuerpo de una skill son entradas separadas. Presupuesto por defecto `maxCalls: 64` |

Para [comprobar una fusión](/docs/guia/ediciones) localmente usa `checkPromptMerge`. Si eliges `proposePromptMerge`, el adaptador recibe las dos líneas seleccionadas con el salto entre ellas. La propuesta requiere una revisión aparte con `approvePromptMerge`.

### Separa el permiso de envío de la aprobación de la regla

Que autorices enviar una frase a un proveedor **no aprueba** la regla que devuelva el modelo. La API obliga a separar ambos pasos con tipos literales (`consent: true` en la petición y `approved: true` en la aprobación). Este ejemplo usa una respuesta fija en memoria y simula la aprobación. Con datos reales, muestra la propuesta junto a la entrada y espera la decisión del revisor antes de llamar a `approveDirective`.

```ts
import {
  approveDirective,
  proposeDirective,
  type DirectiveRequest,
  type Entry,
} from "@words-with-agents/prompts";

const entry: Entry = {
  id: "review",
  kind: "prompt",
  holes: 0,
  source: { path: "review.md", line: 1, column: 1 },
  text: "Only if reviewed, send the draft.",
};

const request: DirectiveRequest = {
  start: 0,
  text: entry.text,
  consent: true,
  provide: async () =>
    JSON.stringify({
      norm: "mustNot",
      action: [18, 32],
      conditions: [{ atom: [8, 16], positive: false, exception: false }],
    }),
};

const proposal = await proposeDirective(entry, request);
// Simulate a reviewer approving this synthetic example.
const rule = approveDirective(proposal, entry, { approved: true });
console.log({ action: rule.action, norm: rule.norm, conditions: rule.conditions });
```

Observa las garantías locales del flujo.

1. **Consentimiento explícito por texto exacto.** Obtén permiso para el fragmento concreto antes de llamar al adaptador (en `readSkill`, el consentimiento cubre toda la entrada, incluidos ejemplos).
2. **Validación estricta de rangos.** El validador comprueba que los desplazamientos UTF-16 (`[18, 32]` para `"send the draft"` y `[8, 16]` para `"reviewed"`) correspondan a palabras reales sin solaparse y que cada hueco entre citas corresponda a conectores, polaridad o puntuación reconocidos.
3. **Aprobación de un solo uso.** `approveDirective` exige la instancia original en memoria de `proposal`, una entrada `entry` sin cambios y las mismas opciones de compilación. Un rango válido solo prueba de dónde salieron las palabras. Una persona debe confirmar si la acción, la modalidad y las condiciones recogen la intención completa antes de meter la regla en el análisis local.
