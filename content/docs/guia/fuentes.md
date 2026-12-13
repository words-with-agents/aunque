---
title: Sigue una instrucción hasta su origen
description: Localiza las palabras que recibe el agente, compón un prompt y contrasta una herramienta con su esquema.
navigation.title: Fuentes y plantillas
navigation.order: 2
---

El agente pide tres ejemplos, aunque en el archivo que tienes abierto solo ves una línea que le pide leer un título. Antes de corregirla, averigua qué se añadió al componer el mensaje.

## Del archivo al texto final

Guarda estas dos secciones en `.agents/prompts.md`. El encabezado de nivel dos da nombre a cada prompt. La referencia en su propia línea incorpora el cuerpo de la segunda sección.

```md
## review

Read {{ data.title }}.
@#limit

## limit

Give {{ data.count: number }} examples.
```

Ejecuta este ejemplo desde la raíz después de compilar el paquete. El catálogo conserva los textos en memoria. Limita la salida a los identificadores y tipos si trabajas con material privado.

```js
import { readFile } from "node:fs/promises";
import { compilePrompts, scan } from "@words-with-agents/prompts";

const path = ".agents/prompts.md";
const files = [{ path, text: await readFile(path, "utf8") }];
console.log(scan(files).entries.map((entry) => entry.id));

const result = compilePrompts(files);
if (result.diagnostics.length) throw Error(result.diagnostics[0].code);
console.log(result.types);
```

Busca `.agents/prompts.md#review`. El tipo generado requiere un título de texto y una cantidad numérica. El valor tres llega después, cuando el programa llama a `renderPrompt`. Para cambiar cuántos ejemplos se piden, revisa el dato que pasa el programa. Para cambiar qué se pide, edita `limit`.

Para ver el resultado, añade este bloque al ejemplo anterior en un proyecto con `@vite-hub/markdown-template@0.0.4`. El adaptador coloca las variables bajo la clave `data` que usa la plantilla.

```js
import { renderPrompt } from "@words-with-agents/prompts";
import { renderMarkdownTemplate } from "@vite-hub/markdown-template";

const review = result.prompts.find((prompt) => prompt.id === path + "#review");
const text = await renderPrompt(review, { title: "Changes", count: 3 }, (template, { data }) =>
  renderMarkdownTemplate(template, { data: { data } }),
);
console.log(text);
```

El mensaje incluye `Read Changes.` y `Give 3 examples.` Imprime el resultado solo con datos de prueba.

Si mueves la sección a otro archivo, usa `@./prompts/checks.md#limit` y entrega ambos archivos en la misma llamada. Una referencia rota invalida el lote. Los orígenes apuntan a la plantilla antes de sustituir las variables. Validar que el título sea una cadena deja abierta la posibilidad de que contenga instrucciones.

## Dos ramas que nunca coinciden

```js
import { scan } from "@words-with-agents/prompts";

const result = scan([
  {
    path: "agent.ts",
    text: 'const agent = defineAgent({ instructions: draft ? "Write a draft." : "Publish." })',
  },
]);
console.log(result.entries.map((entry) => entry.branches));
```

El catálogo registra qué valor de la condición selecciona cada alternativa. Mantén esa información al comparar instrucciones. El escáner lee el código sin ejecutarlo y deja huecos para los valores dinámicos. Un hueco puede cambiar la acción que acabará viendo el agente.

## Contrasta una herramienta MCP

En `.agents/mcp.md`, escribe la descripción del servidor y una sección por herramienta. El nombre del servidor debe coincidir con el de la captura cuando se conoce.

```md
# Library

## read

Read one item.

### Inputs

- `id` The item number.
```

Guarda la respuesta de `tools/list` en `tools.json` y ejecuta el comando con los dos archivos.

```sh
node dist/cli.js .agents/mcp.md tools.json
```

Si el esquema ofrece también `format`, documéntalo aunque sea opcional. Si el servidor devuelve más páginas, conserva `nextCursor`. Una captura parcial puede ocultar herramientas. El chequeo de valores predeterminados compara lo escrito con el esquema y deja pendiente lo que hace el servidor al omitir el argumento.

Con Vite, `promptPlugin({ files })` vigila los archivos enumerados y ejecuta Doctor al cargar `virtual:agent-prompts`. Importa `prompts`, `mcp` y `report` solo en el servidor. La captura se queda fuera del paquete, pero las descripciones y las plantillas contienen texto del proyecto.
