---
title: API de TypeScript
description: Funciones principales de @words-with-agents/prompts, sus argumentos y los resultados que devuelven.
navigation.title: API de TypeScript
navigation.group: Referencia
navigation.order: 2
---

El paquete privado `@words-with-agents/prompts` expone su API principal para Node 24 o superior desde la entrada raíz y una entrada ligera para navegador en `@words-with-agents/prompts/wasm`.

`scan` devuelve el texto original y las rutas de archivo. Trata el catálogo como información privada. Si necesitas informes anónimos sin texto ni rutas, usa `doctor`, `audit`, `auditConversation`, `auditRevision` o los subcomandos de la [línea de comandos](/docs/guia/cli).

## Extracción

Funciones para localizar prompts, comprobar contratos MCP o glosarios y recorrer colecciones de skills o conversaciones. Ver [Fuentes y plantillas](/docs/guia/fuentes) y [Auditoría privada](/docs/guia/auditoria).

### `scan(files, plugins?)`

- **Entradas.** Un array de fuentes `{ path, text }` y una lista opcional de plugins con los ganchos `extract(file, catalog)` y `analyze(catalog)`.
- **Retorno.** Un `Catalog` con `entries` (`id`, `kind`, `text`, `source`, `holes` y `branches` cuando hay ternarios) y `diagnostics` (`code`, `severity`, `message`, `source` y, cuando procede, `related`).
- **Alcance y límites.** Reconoce `.agents/prompts.md`, `.agents/prompts/*.md`, `.agents/mcp.md`, `.agents/glossary.md`, `SKILL.md`, `AGENTS.md`, otros Markdown, JavaScript, TypeScript, YAML de flujos (`jobs.*.steps[].with.prompt`), capturas JSON de MCP y `package.json` fuera de `.agents`. Nunca ejecuta código del proyecto ni sigue enlaces externos. Sustituye valores dinámicos por `{{…}}` y cuenta huecos. Los nombres de constructores y métodos son pistas sintácticas y pueden coincidir con APIs ajenas. Carga solo plugins de confianza.

### `prompt`

- **Entradas.** Etiqueta de plantilla de JavaScript o TypeScript para plantillas propias en código (``prompt`Review ${file}.` ``).
- **Retorno.** La cadena interpolada en tiempo de ejecución.
- **Límites.** Hace interpolación normal sin escapado y nunca se ejecuta durante `scan`. Mantén los valores no confiables separados de las instrucciones.

### `report(catalog, source, code, message, severity?)`

- **Entradas.** El catálogo activo, una ubicación `{ path, line, column }`, código, mensaje y severidad (`"error"` por defecto o `"warning"`).
- **Retorno.** Ninguno. Añade el diagnóstico a `catalog.diagnostics` desde un plugin de `scan`.
- **Límites.** `extract` corre una vez por fuente y `analyze` corre después de la extracción y las comprobaciones integradas.

### `analyzeSkills(files, options?)`

- **Entradas.** Fuentes `{ path, text }` con rutas relativas a una misma raíz y opciones `{ inventory?, complete? }`.
- **Retorno.** `references` con ubicación y estado, `skills` con `initialBytes`, `referenceBytes` y `unmeasured`, `repetitions` entre skills y `diagnostics`.
- **Límites.** Nunca abre enlaces, resuelve enlaces simbólicos ni consulta URLs. Una ruta ausente queda `unchecked` salvo que marques `complete` con un inventario completo que incluya directorios enlazados. Los bytes UTF-8 miden alcance potencial y no tokens reales. Las repeticiones empiezan en 80 caracteres de prosa.

### `analyzeTurns(turns)`

- **Entradas.** Array cronológico de turnos `{ thread, role, text }` con metadatos opcionales `createdBy` y `creationSource`.
- **Retorno.** Contadores de filas e hilos, `signals`, `diagnostics` (`turn.reference`, `turn.revision`, `turn.permission`) y cola `review`, sin texto ni identificadores de hilo.
- **Límites.** Solo analiza mensajes no vacíos con `role` igual a `"user"` y metadatos humanos cuando existen, recortando envoltorios conocidos de agentes T3. La etiqueta `role` no autentica al remitente, las paráfrasis pueden escapar a la comparación y ningún aviso concede autorización.

## Composición

Funciones para ensamblar plantillas Markdown tipadas y cargarlas en servidor con Vite. Ver [Fuentes y plantillas](/docs/guia/fuentes).

### `compilePrompts(files)`

- **Entradas.** Fuentes `{ path, text }` de `.agents/prompts.md` o `.agents/prompts/*.md`. Incluye los archivos a los que apunten las referencias como `@./prompts/checks.md#review`.
- **Retorno.** `{ prompts, diagnostics, types }`. Cada prompt añade `inputs` (mapa de tipos escalares) y `origins` (rangos UTF-16 hacia el archivo original). `types` genera la interfaz `PromptInputs`.
- **Límites.** No lee disco ni evalúa expresiones. `#` queda reservado al encabezado. Las variables sin tipo son `string`, y solo se admiten `string`, `number` o `boolean` con nombres de letras y dígitos ASCII que empiecen por una letra y no sean `constructor` ni `prototype`. Permite hasta 32 inclusiones anidadas, 65.536 partes visitadas y 4.194.304 unidades UTF-16 por lote. Cualquier diagnóstico vacía `prompts` y `types`.

### `renderPrompt(prompt, data, render)`

- **Entradas.** Un `AuthoredPrompt`, el objeto `data` y una función de renderizado asíncrona como `renderMarkdownTemplate`.
- **Retorno.** `Promise<string>` con el Markdown renderizado.
- **Límites.** Solo reenvía propiedades propias escalares declaradas en `prompt.inputs` y exige números finitos. Trata las plantillas como Markdown de confianza porque validar tipos no evita inyección de prompts.

### `promptPlugin(options)`

- **Entradas.** `{ files, doctor? }` con rutas distintas bajo `.agents` (`.agents/prompts.md`, `.agents/prompts/*.md`, `.agents/mcp.md`, `.agents/glossary.md` y capturas `.json`).
- **Retorno.** Plugin de Vite que expone el módulo virtual `virtual:agent-prompts` con `{ prompts, mcp, report }`.
- **Límites.** Requiere entorno de servidor en Vite, rechaza importaciones de cliente, devuelve 404 para peticiones directas en desarrollo y exige archivos regulares sin enlaces simbólicos. Ejecuta `doctor` al cargar y detiene la carga ante cualquier diagnóstico de error.

## Doctor

Compilación estructural de instrucciones, análisis por dominio, lectura semántica y flujos asistidos con aprobación humana. Ver [Primer diagnóstico](/docs/guia/doctor), [El caso de Sofía](/docs/guia/sofia) y [Auditoría privada](/docs/guia/auditoria).

### `doctor(sources, options?)`

- **Entradas.** Fuentes `{ path, text }` sin rutas duplicadas y opciones `{ configure?, rules?, semantics? }`.
- **Retorno.** Informe anónimo con `files`, `entries`, `coverage` (`directive`, `fact`, `excluded`, `unresolved`, `holes`), `diagnostics` con sugerencias y `semantics` opcional.
- **Límites.** Cada entrada tiene su propio `scope` salvo que asignes el mismo `scope` a varias entradas mediante `configure`. Los ganchos son código local de confianza que recibe copias privadas. Cada regla síncrona devuelve índices de nodo base cero y cualquier error o índice inválido detiene la ejecución. Un resultado sin errores puede seguir teniendo texto `unresolved`.

### `compilePrompt(entry, options?)`

- **Entradas.** Una `Entry` del catálogo y las opciones `{ scope?, rank?, facts? }`.
- **Retorno.** `{ scopes, relations, nodes, diagnostics, coverage }`. Los nodos son `directive`, `fact`, `excluded` o `unresolved`, y las relaciones son `inherits`, `continues`, `candidate`, `refers` y `follows`.
- **Límites.** Reconoce un subconjunto de inglés, español y Markdown dentro de una única entrada y admite una referencia temporal por directiva. `facts` solo clasifica líneas exactas no soportadas. Deja sin resolver referencias dudosas o guardas ilegibles, lo que puede ocultar un conflicto real si no revisas `unresolved`.

### `analyzeEach(entry, domain, options?)`

- **Entradas.** Una `Entry`, un dominio `{ domain, items }` donde cada elemento trae `id` y hechos booleanos exactos, y `CompileOptions` opcionales.
- **Retorno.** Un resultado por elemento con `id`, `nodes` activos, `unresolved` y `analysis` procedente de `analyzeProgram`.
- **Límites.** Admite hasta 64 elementos con identificadores únicos no vacíos y solo lee instrucciones cuantificadas (`For each`, `For every`, `Para cada`, `Por cada`) sobre el dominio indicado. Los hechos omitidos y las ramas de código permanecen simbólicos.

### Semántica de secuencias y tablas

- **`compilePassages(entry, options?)`, `readInstructionTables(entry, options?)`, `compileSequences(entry, options?)`, `analyzeSequences(events)` y `analyzeInterpretations(passages, rows, options?)`.** Modelan límites de frecuencia por pasada, tablas de orden habitual u obligatorio, repeticiones con `again` y excepciones independientes en el mismo párrafo.
- **`interpretationStatus(pair, assumptions?)` y `frequencyViolation(limit, trace)`.** Permiten comprobar una interpretación concreta de un par (`sequence`, `load`, `pass`) o localizar el primer índice de una traza que supera un límite.
- **Límites.** Mantén estos datos en local porque contienen texto fuente. Doctor omite la pasada semántica en entradas con huecos o ramas y limita cada grupo de secuencias a 8 condiciones distintas (`semantic.sequenceLimit`). En la CLI los ámbitos por entrada van separados, así que usa la API para enlaces de identidad revisados (`bindings`), ámbitos compartidos y rangos.

### Lectura asistida y siete formas

- **`proposeDirective(entry, request, options?)` y `approveDirective(proposal, entry, decision, options?)`.** Piden a un adaptador `provide` una lectura JSON de un fragmento `unresolved` independiente con `consent: true` y convierten la propuesta en regla tras aprobación individual única con `approved: true`. El fragmento enviado admite hasta 4096 unidades UTF-16.
- **`readSkill(entry, request, options?)` y `coordinateSkill(entry, request, options?)`.** Orquestan clasificación y propuestas sobre una entrada con consentimiento explícito, presupuestos (`maxCalls`, `maxTokens`), revisión cruzada (`challenge`) y caché privada opcional. Solo `report` y `trace` son anónimos. Ningún acuerdo entre modelos sustituye `approveDirective`.
- **`reviewWays(compiled, readings)` y `qualityRule(annotate, record)`.** Validan la presencia de campos de las siete lecturas humanas (`essence`, `accident`, `potency`, `act`, `habit`, `law`, `prudentialException`) e integran la comprobación como regla de `doctor`. Comprueban la estructura de la evidencia, pero no su veracidad ni alteran la prioridad de una directiva.

## Lógica

Evaluación de normas, detección de conflictos y ciclos temporales y generación de pruebas verificables con Lean. Ver [Permisos y conflictos](/docs/guia/decisiones).

### `analyzeClauses(entry)`

- **Entradas.** Una `Entry`.
- **Retorno.** `{ clauses, abstentions }` con modalidad (`must`, `mustNot`, `may`, `needNot`), acción, condiciones (`atom`, `positive`, `exception`), posiciones y motivos de abstención.
- **Límites.** Cubre un subconjunto directo de inglés y español, conserva mayúsculas en objetos y condiciones y salta ejemplos marcados, citas y código. La ausencia de cláusulas no demuestra que el texto carezca de instrucciones.

### `analyzeConflicts(clauses, options?)`

- **Entradas.** Lista de cláusulas y opciones `{ scope?, rank?, duplicateKey?, maxAtoms? }`.
- **Retorno.** `{ groups, diagnostics }` con códigos `logic.conflict`, `logic.duplicate`, `logic.impossible` y `logic.limit`, más testigos booleanos `witness`.
- **Límites.** Compara cláusulas con la misma acción exacta dentro de cada ámbito y supone que átomos distintos varían de forma independiente. El techo por defecto es de 8 átomos y un presupuesto de 65.536 evaluaciones por grupo (`2 ** atoms * rules ** 2`). Superar ese límite emite `logic.limit` y deja el grupo sin veredicto.

### `analyzeProgram(nodes)`

- **Entradas.** Array de `PromptNode` producido por `compilePrompt`.
- **Retorno.** `{ groups, indices, diagnostics, cycles }`, combinando conflictos de obligaciones con ciclos de orden estricto (`logic.cycle`).
- **Límites.** Solo trata como orden estricto `before` y `after` en obligaciones `must` entre acciones no opacas. Deja `until`, eventos opacos, permisos y prohibiciones con tiempo en `logic.temporal` para revisión manual. Aplica límites de 8 átomos, 256 reglas y 65.536 combinaciones por ámbito.

### Decisiones y diferencias entre políticas

`evaluate(policy)`, `comparePolicies(reference, candidate)` y `diffPolicies(reference, candidate)`

- **Entradas.** Una o dos políticas `{ action, scenarios, rules }` con escenarios `{ id, inScope }` y reglas `{ id, cases, norm, rank }`.
- **Retorno.** `evaluate` devuelve decisiones con estado `clear`, `gap`, `conflict`, `outside` o `leak`, reglas efectivas, suprimidas y pares en conflicto. `comparePolicies` devuelve casos `Example[]` comparando modalidades efectivas. `diffPolicies` devuelve `witnesses` con salidas `lost` y `added`, banderas `preserved` y `noAdditions` y recuentos totales y en ámbito.
- **Límites.** Cada política modela una sola acción sobre un dominio cerrado de escenarios. El silencio nunca crea `may` ni `needNot`. `comparePolicies` exige una referencia resuelta sin `gap`, `conflict` ni `leak`, y `diffPolicies` requiere al menos un escenario dentro de ámbito.

### Pruebas Lean y navegador

- **`leanCheck(policy, expected?)`, `leanComparison(reference, candidate)`, `conflictProof(group)` y `cycleProof(cycle)`.** Devuelven código Lean autónomo usando únicamente índices numéricos y booleanos, sin texto del prompt ni identificadores privados. Lean verifica las decisiones del modelo compilado, nunca si la lectura refleja la intención del autor.
- **`checkLeanWasm(witness, createWorker, timeoutMs?)`** desde `@words-with-agents/prompts/wasm`. Recibe un `Cycle` o `ConflictGroup` y una factoría de worker de navegador de confianza (tiempo límite por defecto de 60.000 ms). Devuelve `"verified"` o `"rejected"` y termina el worker al acabar. El paquete no incluye ningún worker ni binario Wasm y solo acepta `propext` como axioma.

## Cambios

Comparación de versiones, puntuación de densidad y comprobación de ediciones o fusiones sin pérdida de permisos. Ver [Ediciones y fusiones](/docs/guia/ediciones).

### `compareRevisions(before, after, options?)`

- **Entradas.** Dos `Entry` y opciones `{ tokens?, facts? }`.
- **Retorno.** Recuentos `before` y `after`, `diagnostics` (`revision.*`) y `score`.
- **Límites.** Compara acciones, condiciones escritas y el orden en procedimientos numerados, y señala pasajes sin clasificar con posibles restricciones. `score` queda en `null` si falta `tokens` o si hay abstenciones, ambigüedad o pasos reordenados.

### `score(tokens, units, examples)`

- **Entradas.** Recuento entero positivo de tokens, anotaciones `{ id, kind, kept }` (`"fact"` o `"instruction"`) y casos `{ id, expected, observed }`.
- **Retorno.** `{ tokens, facts, instructions, fidelity, failed, lost, per100 }`.
- **Límites.** `fidelity` queda en `null` sin casos y `per100` queda en `null` salvo fidelidad del 100 % con todas las unidades conservadas. La métrica solo vale lo que valgan los casos y anotaciones aportados.

### Lectura del significado

`readPromptMeaning(entry, options)` y `comparePromptMeaning(before, after, check)`

- **Entradas.** `readPromptMeaning` recibe una `Entry` y `{ scope, authority, rank, facts?, exceptions? }`. `comparePromptMeaning` recibe dos lecturas y `{ tokenizer, countTokens, caseIds, examples }`.
- **Retorno.** Unidades únicas citadas con desplazamientos UTF-16 y una comparación con densidad por 100 tokens y por 100 puntos de código Unicode.
- **Límites.** Lee una frase independiente o un par controlado por línea no vacía. Conserva las lecturas en local. La densidad queda en `null` ante líneas sin cubrir, cambios de orden, huecos, conflictos o casos fallidos.

### Edición de una instrucción

`checkPromptEdit(entry, replacement, options)` y `suggestShorterPrompt(entry, options)`

- **Entradas.** Una `Entry`, la cadena candidata en `checkPromptEdit` y `EditOptions` (`countTokens`, `scope?`, `rank?`, `facts?`, `readings?`).
- **Retorno.** `{ before, after, score, recommend }` en `checkPromptEdit`, y `{ text, check }` o `null` en `suggestShorterPrompt`.
- **Límites.** Compara en el mismo alcance, rango y rama, y solo recomienda si mantiene cada unidad en su posición y reduce tokens. `suggestShorterPrompt` únicamente prueba a quitar fórmulas iniciales como `please` o `por favor` y nunca modifica archivos.

### Fusión de dos instrucciones

`checkPromptMerge(entry, options, replacement?)`, `proposePromptMerge(entry, options, request)` y `approvePromptMerge(proposal, entry, options, decision)`

- **Entradas.** Una `Entry` con una prohibición por defecto y un permiso de mayor rango en inglés, `MergeOptions` (`MeaningOptions` más `tokenizer` y `countTokens`) y opcionalmente una línea candidata o un adaptador con `consent: true`.
- **Retorno.** `{ originals, proposed, text, when, reference, candidate, decisions, check, recommend }`, o `null` en `checkPromptMerge` fuera de su gramática controlada.
- **Límites.** Si una fusión pierde el permiso expreso o no ahorra tokens, el informe indica `recommend: false`. `proposePromptMerge` limita entrada y respuesta a 4096 unidades UTF-16 y `approvePromptMerge` solo aprueba una vez una propuesta recomendada con entradas intactas y `approved: true`.

## Auditoría en memoria

Versiones programáticas de los informes anónimos de la CLI. Ver [Auditoría privada](/docs/guia/auditoria) y [Línea de comandos](/docs/guia/cli).

- **`audit(sources, options?)`.** Combina catálogo, cláusulas, referencias de skills y conflictos por ámbito de entrada. Acepta `{ inventory?, complete? }` y devuelve recuentos, `byFile`, `review`, `skills` y `diagnostics` sin rutas ni texto.
- **`auditConversation(jsonl)`.** Analiza una cadena JSON Lines con `thread`, `role` y `text` por línea. Lanza `InvalidTurn` con el número de línea si alguna fila no es válida.
- **`auditRevision(before, after, options?)`.** Compara dos cuerpos de prompt en texto plano con `{ tokens?, facts? }` y devuelve diagnósticos y puntuación sin exponer el contenido.
