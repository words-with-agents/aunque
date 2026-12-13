---
title: Prompts
seo.title: Introducción a Prompts
description: Una librería de TypeScript para localizar, componer y revisar las instrucciones que recibe un agente.
navigation.title: Introducción
navigation.order: 1
---

Las instrucciones de un agente pueden estar repartidas entre un archivo Markdown, una plantilla de TypeScript y la descripción de una herramienta. Con `@words-with-agents/prompts` puedes averiguar de dónde sale cada fragmento, comprobar si coincide con el contrato de la herramienta y ver qué cambia al editarlo.

Puedes usar la [API de TypeScript](/docs/guia/api) con el contenido de los archivos en memoria o pasar sus rutas a la [línea de comandos](/docs/guia/cli). El análisis estático se ejecuta en tu equipo, sin arrancar el proyecto ni consultar a un modelo.

## Qué devuelve la librería

**Localizar un texto** e **interpretar una regla** son operaciones distintas. `scan` devuelve un catálogo de los textos que encuentra. `doctor` indica qué instrucciones ha podido analizar y dónde detecta problemas.

```ts
import { doctor, scan } from "@words-with-agents/prompts";

const path = ".agents/prompts.md";
const text = "## review\nSummarize {{ data.title }}.";
const files = [{ path, text }];

const { entries } = scan(files);
const { coverage } = doctor(files);

console.log(entries[0].id); // ".agents/prompts.md#review"
console.log(entries[0].source.line); // 2
console.log(coverage.unresolved); // 1
```

El catálogo identifica la plantilla `review` y la sitúa en la línea 2. El valor de `data.title` se conocerá al usarla. Doctor deja la frase pendiente de revisión (`unresolved`), así que un informe sin conflictos diría muy poco sobre esa instrucción.

## Guías prácticas

- [Fuentes y plantillas](/docs/guia/fuentes) explica cómo componer un prompt y comprobar los parámetros de una herramienta MCP.
- [Primer diagnóstico](/docs/guia/doctor) muestra cómo volver desde un aviso hasta las líneas que lo provocaron.
- [Ediciones y fusiones](/docs/guia/ediciones) comprueba si una versión más corta conserva los permisos de la original.

El paquete es privado y su nombre es provisional. Esta documentación corresponde a la revisión `920db62` y requiere Node.js 24 o posterior.
