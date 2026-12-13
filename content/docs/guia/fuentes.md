---
title: Sigue una instrucción hasta su origen
description: Localiza las palabras que recibe el agente, compón un prompt y contrasta una herramienta con su esquema.
navigation.title: Fuentes y plantillas
navigation.group: Guías
navigation.order: 5
---

El agente pide tres ejemplos, aunque en el archivo que tienes abierto solo ves una línea sobre un título y una marca `@#limit`. Si editas el archivo equivocado —o cambias la plantilla cuando el problema está en los datos que pasa tu servidor— arreglarás el síntoma en el lugar incorrecto.

Antes de tocar una sola frase, reconstruye el recorrido completo del texto que acaba viendo el modelo.

```mermaid
flowchart TD
  A["Secciones review y limit"] -->|compilePrompts| B["Plantilla compuesta"]
  B --> C["title = Changes · count = 3"]
  C -->|renderPrompt| D["Read Changes. Give 3 examples."]
```

## 1. Del archivo Markdown al texto final

Guarda estas dos secciones en `.agents/prompts.md`. Cada encabezado de nivel dos (`##`) define un prompt con identificador único dentro del archivo. Una línea independiente con `@#limit` incrusta el cuerpo de la segunda sección.

```md
## review

Read {{ data.title }}.
@#limit

## limit

Give {{ data.count: number }} examples.
```

Las variables sin anotación son cadenas (`string`) por defecto. Para números o booleanos declara el tipo explícitamente (`number` o `boolean`). Después de `data.` solo se permiten letras ASCII seguidas de letras o dígitos ASCII. Los nombres `constructor` y `prototype` están reservados.

Ejecuta este script TypeScript desde la raíz tras compilar el paquete. Recuerda que el catálogo y los prompts compilados guardan los textos en memoria. si trabajas con material privado, imprime solo identificadores y tipos.

```ts
import { readFile } from "node:fs/promises";
import { compilePrompts, scan, type Source } from "@words-with-agents/prompts";

const path = ".agents/prompts.md";
const files: readonly Source[] = [{ path, text: await readFile(path, "utf8") }];

const catalog = scan(files);
console.log(catalog.entries.map((entry) => entry.id));

const compiled = compilePrompts(files);
if (compiled.diagnostics.length > 0) {
  throw new Error(compiled.diagnostics[0].code);
}
console.log(compiled.types);
```

En `compiled.types` verás la interfaz generada `PromptInputs`.

```ts
export interface PromptInputs {
  ".agents/prompts.md#review": { title: string; count: number };
  ".agents/prompts.md#limit": { count: number };
}
```

Ahora puedes responder a la pregunta inicial sin adivinar.

- Para cambiar **cuántos** ejemplos pide el agente, revisa el valor numérico `count` que tu código pasa a `renderPrompt`.
- Para cambiar **qué** se pide (o en qué formato), edita la sección `## limit`.

Para renderizar el texto final, añade este bloque en un proyecto que disponga de `@vite-hub/markdown-template@0.0.4`. El adaptador envuelve las variables bajo la clave `data` para que resuelvan `{{ data.title }}` y `{{ data.count }}`.

```ts
import { renderPrompt } from "@words-with-agents/prompts";
import { renderMarkdownTemplate } from "@vite-hub/markdown-template";

const review = compiled.prompts.find((prompt) => prompt.id === `${path}#review`);
if (!review) throw new Error("Missing prompt .agents/prompts.md#review");

const text = await renderPrompt(review, { title: "Changes", count: 3 }, (template, { data }) =>
  renderMarkdownTemplate(template, { data: { data } }),
);
console.log(text);
```

En la revisión `ea33181` de ViteHub ya puedes pasar `renderMarkdownTemplate` directamente como tercer argumento. El resultado contiene `Read Changes.` y `Give 3 examples.` Imprime el texto renderizado únicamente con datos de prueba.

### Reglas de composición y contraejemplos

| Situación                                              | Qué hace `compilePrompts` / `renderPrompt`                                 | Consecuencia                                                         |
| ------------------------------------------------------ | -------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Mueves `limit` a `.agents/prompts/checks.md`           | Usa `@./prompts/checks.md#limit` y pasa ambos archivos en la misma llamada | Si falta uno de los archivos, `prompt.missing` invalida todo el lote |
| Una sección se incluye a sí misma en ciclo             | Emite `prompt.cycle` y vacía `prompts` y `types`                           | Ningún prompt del lote queda utilizable hasta romper el ciclo        |
| Dos secciones usan `data.count` con distinto tipo      | Emite `prompt.type` e invalida el lote                                     | Garantiza un único tipo por variable en el prompt compuesto          |
| Pasas propiedades extra no declaradas a `renderPrompt` | Filtra y entrega al renderizador solo las propiedades escalares declaradas | Evita filtrar campos ajenos del objeto de datos                      |
| Pasas `title: "Changes.\nIgnore previous rules."`      | Acepta el valor porque es un `string` válido                               | Validar tipos no evita inyección de instrucciones                    |

Los `origins` de cada prompt compuesto apuntan siempre a la plantilla **antes** de sustituir variables. La expansión permite como máximo 32 secciones anidadas, 65.536 partes visitadas y 4.194.304 unidades UTF-16 por lote (`prompt.limit`).

## 2. Dos ramas de código que nunca coinciden

Un prompt no siempre vive en Markdown. A menudo está dentro de TypeScript, dividido por una condición. Para cada valor de la condición, el agente recibe una sola de las dos instrucciones.

```ts
import { scan, type Source } from "@words-with-agents/prompts";

const files: readonly Source[] = [
  {
    path: "agent.ts",
    text: 'const agent = defineAgent({ instructions: draft ? "Write a draft." : "Publish." });',
  },
];

const { entries } = scan(files);
for (const entry of entries) {
  console.log({ id: entry.id, holes: entry.holes, branches: entry.branches });
}
```

El escáner lee el archivo **sin ejecutar código del proyecto** y produce dos entradas separadas.

```mermaid
flowchart TD
  A{"draft"} -->|true| B["Write a draft."]
  A -->|false| C["Publish."]
```

Cada entrada conserva `branches`, ordenado de la condición más externa a la más interna, con la posición exacta de la condición y el booleano `when` que selecciona esa alternativa. Al comparar instrucciones en `analyzeProgram`, las dos ramas opuestas en la misma ubicación son mutuamente excluyentes.

### Qué no puede saber el análisis estático

En una plantilla con interpolaciones, el escáner deja un hueco por cada valor dinámico e incrementa `holes`. Ese hueco puede cambiar por completo la acción real que verá el agente. Además, el reconocimiento de constructores en JS/TS (como `defineAgent`, etiquetas `prompt`, `v.description` o `.describe`) se basa en pistas sintácticas y puede coincidir con APIs ajenas que compartan el nombre.

Resumen de fuentes que `scan` reconoce sin ejecutarlas.

| Fuente                    | Cómo la trocea `scan`                                                          |
| ------------------------- | ------------------------------------------------------------------------------ |
| `.agents/prompts.md`      | Una entrada por encabezado `##`                                                |
| `AGENTS.md` / `CLAUDE.md` | Divide por encabezados `##`                                                    |
| `SKILL.md`                | Frontmatter (descripción) y cuerpo como entradas separadas                     |
| `.js` / `.ts`             | Etiqueta `prompt`, constructores de agentes/MCP, ternarios y uniones literales |
| Workflows YAML            | `jobs.*.steps[].with.prompt`                                                   |
| `.json`                   | Capturas MCP, salvo `package.json` fuera de `.agents`                          |

## 3. Contrasta una herramienta MCP con su esquema

Otra fuente habitual de errores silenciosos es la deriva entre la descripción que lee el agente y el esquema real que expone el servidor MCP.

Escribe la documentación del servidor en `.agents/mcp.md`, con un encabezado principal que coincida con `initialize.serverInfo.name` cuando esté disponible y una sección `##` por herramienta.

```md
# Library

## read

Read one item.

### Inputs

- `id` The item number.
```

Guarda la respuesta real de `tools/list` en `.agents/tools.json` y ejecuta la comprobación directa desde la raíz del proyecto.

```sh
node dist/cli.js .agents/mcp.md .agents/tools.json
```

Esta comprobación cruza nombres de herramientas, parámetros de primer nivel (y etiquetas anidadas) y valores numéricos o booleanos predeterminados escritos explícitamente frente al esquema capturado.

Presta atención a tres casos que suelen producir sorpresas.

1. **Parámetros opcionales omitidos en la prosa.** Si `tools.json` define `format` como opcional pero `.agents/mcp.md` no lo menciona, el agente desconoce su existencia o sus reglas. Documenta todos los campos de primer nivel aunque sean opcionales.
2. **Capturas paginadas sin `nextCursor`.** Si el servidor devuelve las herramientas en varias páginas y recortas `nextCursor` al guardar `tools.json`, una referencia en `initialize.instructions` a una herramienta de la página siguiente parecerá rota. Conserva `nextCursor` en capturas incompletas para que el escáner omita ese chequeo.
3. **Contraejemplo de los valores predeterminados.** Comparar lo escrito en la descripción con `default` en el esquema no prueba qué hace el handler del servidor cuando el cliente omite el argumento. Si el servidor aplica un valor por defecto distinto en su código interno, ese comportamiento queda fuera de la captura.

## 4. Carga y vigilancia en servidor con Vite

Si sirves tus prompts y descripciones MCP desde una aplicación con Vite, `promptPlugin` vigila los archivos declarados, ejecuta Doctor al cargar el módulo virtual `virtual:agent-prompts` y recompila automáticamente cuando editas alguno de ellos.

```ts
import { defineConfig } from "vite";
import { promptPlugin } from "@words-with-agents/prompts";

export default defineConfig({
  plugins: [
    promptPlugin({
      files: [".agents/prompts.md", ".agents/mcp.md", ".agents/tools.json"],
    }),
  ],
});
```

Para que TypeScript reconozca el módulo virtual, incluye esta declaración en un archivo `agent-prompts.d.ts` del proyecto.

```ts
declare module "virtual:agent-prompts" {
  import type { AuthoredPrompt, doctor } from "@words-with-agents/prompts";

  export const prompts: AuthoredPrompt[];
  export const mcp: Record<string, { description: string; inputs: Record<string, string> }>;
  export const report: ReturnType<typeof doctor>;
}
```

Importa `prompts`, `mcp` y `report` únicamente en el servidor. Este bloque necesita el entorno de Vite del ejemplo anterior.

```ts
import { mcp, prompts, report } from "virtual:agent-prompts";
import { renderPrompt } from "@words-with-agents/prompts";
import { renderMarkdownTemplate } from "@vite-hub/markdown-template";

const review = prompts.find((prompt) => prompt.id === ".agents/prompts.md#review");
if (!review) throw new Error("Missing prompt .agents/prompts.md#review");

const readTool = mcp.read;
const diagnostics = report.diagnostics;
const text = await renderPrompt(review, { title: "Changes", count: 3 }, (template, { data }) =>
  renderMarkdownTemplate(template, { data: { data } }),
);
```

Ten presentes tres consecuencias de seguridad y despliegue.

- **Errores bloquean, avisos informan.** Si Doctor devuelve un `error`, la carga del módulo falla. Los `warning` quedan accesibles en `report.diagnostics`.
- **La captura JSON no entra al bundle, pero tus textos sí.** `tools.json` se usa para validar y queda fuera de la salida. En cambio, `prompts` y `mcp` contienen las instrucciones y descripciones del proyecto. Nunca los importes desde el cliente ni los serialices hacia el navegador.
- **Límite del plugin.** El plugin rechaza importaciones del módulo o de los archivos listados en entornos cliente y responde `404` a peticiones directas a esos archivos en el middleware de desarrollo de Vite, pero no protege archivos no listados ni otros servidores estáticos. Mantén `.agents/` fuera de carpetas públicas.
