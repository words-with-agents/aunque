---
title: Línea de comandos
description: Cómo ejecutar Prompts en local e interpretar sus informes y códigos de salida.
navigation.title: Línea de comandos
navigation.group: Referencia
navigation.order: 3
---

La CLI se ejecuta en local desde el repositorio privado de `@words-with-agents/prompts` (nombre provisional). No requiere red, servidor remoto ni modelos de lenguaje. Para integrar el análisis desde código o compartir ámbitos entre archivos, consulta la [API de TypeScript](/docs/guia/api).

## Preparación una sola vez

Desde la raíz del repositorio privado necesitas Node 24 o superior y la versión de pnpm fijada en el proyecto (`pnpm@12.28.0`).

```sh
pnpm install --frozen-lockfile
pnpm build
```

Tras compilar, ejecuta el binario con `node dist/cli.js` seguido del comando y tus archivos (o usa `prompts` si el ejecutable declarado en `package.json` está disponible en tu entorno).

## Comandos

La CLI solo lee los archivos que indiques y los datos que le pases por la entrada estándar.

| Comando                                                                    | Uso principal                                                                          | Guía relacionada                             |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------------- |
| `node dist/cli.js --help`                                                  | Muestra la ayuda compacta en `stdout`                                                  | —                                            |
| `node dist/cli.js <files...>`                                              | Escanea prompts, contratos MCP, glosario y `package.json`                              | [Fuentes y plantillas](/docs/guia/fuentes)   |
| `node dist/cli.js doctor [--semantics] <files...>`                         | Comprueba cobertura, conflictos, ciclos, versiones del gestor de paquetes y secuencias | [Primer diagnóstico](/docs/guia/doctor)      |
| `node dist/cli.js audit [--complete] [--inventory <paths.txt>] <files...>` | Audita cláusulas, conflictos, enlaces de skills y repeticiones                         | [Auditoría privada](/docs/guia/auditoria)    |
| `node dist/cli.js turns < conversation.jsonl`                              | Revisa referencias, correcciones y cambios de permiso en hilos                         | [Auditoría privada](/docs/guia/auditoria)    |
| `node dist/cli.js compare [--tokens <count>] <before> <after>`             | Compara dos versiones de un prompt y calcula densidad opcional                         | [Ediciones y fusiones](/docs/guia/ediciones) |

### Opciones y entrada estándar

- **Entrada estándar (`-`).** Puedes pasar `-` una sola vez como archivo de texto plano en `doctor`, `audit` o `compare`. `turns` lee siempre JSON Lines desde la entrada estándar y rechaza argumentos adicionales.
- **`doctor`.** Pasa cada archivo una sola vez. Incluye `AGENTS.md` o `CLAUDE.md` junto al `package.json` de la misma carpeta para comprobar `guide.packageManager`. Añade `--semantics` para activar el análisis de límites de frecuencia, excepciones y tablas de secuencias. En la CLI cada entrada conserva su propio ámbito.
- **`audit`.** Usa `--inventory <paths.txt>` con un archivo que liste una ruta por línea relativa al mismo directorio que los archivos de entrada (no admite `-` ni un valor vacío). Añade `--complete` solo cuando los archivos entregados más el inventario cubran todos los destinos locales posibles, incluidos directorios enlazados.
- **`compare`.** Acepta exactamente dos entradas. Si pasas `--tokens <count>`, debe ser un entero positivo con el recuento real de tokens de la segunda versión.

```sh
node dist/cli.js .agents/mcp.md tools.json .agents/glossary.md
node dist/cli.js doctor --semantics AGENTS.md package.json
node dist/cli.js audit --inventory paths.txt --complete skills/*/SKILL.md
node dist/cli.js turns < conversation.jsonl
node dist/cli.js compare --tokens 38 original.md revision.md
```

## Salida

El formato cambia según uses el escáner base o uno de los cuatro subcomandos privados.

- **Comando base `prompts <files...>`.** Escribe un JSON de recuentos en `stdout` (`entries`, `partial`, `diagnostics`) y formatea cada diagnóstico en `stderr` con ruta, línea y columna.
- **Subcomandos `doctor`, `audit`, `turns` y `compare`.** Escriben un único objeto JSON en `stdout`. Los archivos, turnos, líneas y columnas se numeran desde 1 según el orden en que pasaste los argumentos o las líneas de entrada.
- **Errores de entrada en subcomandos.** Si faltan argumentos, falla una lectura o llega un JSONL mal formado, imprimen `{"error":{"code":"input.invalid",...}}` o `{"error":{"code":"turn.invalid","line":...,"message":...}}` en `stdout`.

Una lista `diagnostics` vacía puede dejar frases pendientes de revisión. Consulta `coverage` en `doctor`, `byFile` y `review` en `audit`, y `analyzed`, `skipped` y `review` en `turns`.

## Privacidad

- **Comando base `prompts <files...>`.** Muestra las rutas de archivo en `stderr`, pero nunca imprime el texto de las entradas.
- **Subcomandos `doctor`, `audit`, `turns` y `compare`.** Omiten rutas de archivo, identificadores de hilo y texto del prompt en toda su salida, incluso en los errores de entrada. Conserva los archivos originales en tu máquina para cruzar cada número de archivo o turno con su posición.
- **Ejecución aislada.** La CLI no ejecuta código del proyecto ni scripts citados en skills, no abre enlaces, no sigue rutas listadas en el inventario y no envía datos por red.

## Códigos de salida

Doctor puede señalar una contradicción con el aviso `logic.conflict` y terminar con código `0`. Si quieres detener una integración continua ante ese aviso, comprueba también los códigos de `diagnostics`.

| Código | En `prompts <files...>`                                                                                  | En `doctor`, `audit`, `turns` y `compare`                                       |
| ------ | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `0`    | Sin errores (los avisos de glosario o referencias sin resolver no alteran el estado)                     | Sin diagnósticos de severidad `error` (puede haber avisos o texto `unresolved`) |
| `1`    | Errores de contrato o entrada inválida detectados durante el escaneo                                     | Al menos un diagnóstico del informe tiene severidad `error`                     |
| `2`    | Sin argumentos o algún archivo ausente o ilegible (mantiene `2` aunque el resto del lote genere errores) | Opciones inválidas, archivo ilegible o línea JSONL no válida                    |
