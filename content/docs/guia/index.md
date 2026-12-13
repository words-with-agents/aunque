---
title: Encuentra la primera contradicción
description: Comprueba qué instrucciones entendió Doctor y vuelve a las dos líneas que chocan.
navigation.title: Primer diagnóstico
navigation.order: 1
---

Imagina que un agente recibe dos instrucciones sobre el mismo informe. Una le exige publicarlo y la otra se lo prohíbe. Antes de cambiar el texto, averigua si Doctor ha reconocido **las dos** y si se aplican a la vez.

## Prueba con dos líneas

Desde la raíz del proyecto privado, usa Node 24 o posterior y la versión de pnpm que fija el proyecto. El nombre del paquete es provisional.

```sh
pnpm install --frozen-lockfile
pnpm build
printf '%s\n' 'Publish the report.' 'Never publish the report.' | node dist/cli.js doctor -
```

El guion indica que el texto llega por la entrada estándar. Busca primero `coverage.directive`. Debe valer **2**. Después busca el aviso `logic.conflict` en `diagnostics`. Los campos `source` y `related` señalan las líneas 1 y 2. El informe usa números de archivo, línea y columna a partir de uno para que puedas localizar las frases sin imprimir el texto ni las rutas.

## Separa los casos

Supón que el editor decide cuándo publicar. Escribe la condición en las dos instrucciones y vuelve a ejecutar Doctor.

```sh
printf '%s\n' 'If approved, publish the report.' 'If not approved, do not publish the report.' | node dist/cli.js doctor -
```

Con aprobación se aplica la obligación. Sin ella se aplica la prohibición. Comprueba que sigues teniendo dos instrucciones y que el conflicto desaparece. Antes de aceptar el cambio, confirma con el autor que la aprobación **obliga** a publicar. Si solo da permiso, la frase adecuada es `If approved, you may publish the report.`

## Cuando el informe sale limpio

Prueba con una referencia que exige contexto.

```sh
printf '%s\n' 'Read the draft.' 'Never publish it.' | node dist/cli.js doctor -
```

Vuelve a las dos posiciones de `compiler.review`. ¿Se refiere el pronombre al borrador? Si es así, escribe `Never publish the draft.` y repite la prueba. Un fragmento pendiente de interpretación cuenta en `unresolved`. Uno que queda fuera del análisis cuenta en `excluded`. Los huecos dinámicos aparecen en `holes`.

El conflicto del primer ejemplo es un aviso. El proceso termina con código 0 si solo hay avisos, 1 si hay errores de diagnóstico y 2 si falla la entrada. Para decidir si la revisión está completa, contrasta la cobertura con las frases que esperabas comprobar.

## Elige qué revisar

- [Fuentes y plantillas](/docs/guia/fuentes) explica de dónde sale una instrucción que no aparece en el archivo abierto.
- [Permisos y conflictos](/docs/guia/decisiones) muestra cómo comprobar si el agente puede esperar.
- [El caso de Sofía](/docs/guia/sofia) cambia la duración de una pasada y compara dos resultados.
- [Ediciones y fusiones](/docs/guia/ediciones) mide qué se pierde al ahorrar tokens.
- [Auditoría privada](/docs/guia/auditoria) detalla qué se imprime y qué podría recibir un proveedor.

La guía toma como base la revisión `ccb96fc` de `@words-with-agents/prompts`. El capítulo de ediciones separa los ejemplos de la propuesta `35bc43b`. La lectura de tablas y límites por pasada sigue en estudio.
