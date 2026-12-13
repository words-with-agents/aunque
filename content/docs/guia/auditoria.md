---
title: Revisa un proyecto sin exponer los textos
description: Elige el informe adecuado, localiza lo que quedó pendiente y decide qué datos pueden salir del equipo.
navigation.title: Auditoría privada
navigation.order: 6
---

Si alguien te envía un informe con cero conflictos, pídele que compruebe cuántas frases pudo comparar. Para investigar un caso basta a menudo con el número del archivo y las dos posiciones del aviso. Conserva los originales en el equipo donde hiciste la revisión.

## Elige la entrada

Ejecuta cada comando con tus propios archivos desde la raíz del proyecto compilado.

```sh
node dist/cli.js doctor AGENTS.md package.json
node dist/cli.js audit --inventory paths.txt --complete skills/*/SKILL.md
node dist/cli.js turns < conversation.jsonl
node dist/cli.js compare original.md revision.md
```

- **Guías.** Si la guía fija una versión exacta del gestor de paquetes y el manifiesto vecino fija otra, `guide.packageManager` señala ambos lugares. Pasa los dos archivos. Doctor no busca en directorios superiores.
- **Colecciones.** Escribe en `paths.txt` una ruta por línea desde la misma raíz que los argumentos. Usa `--complete` solo cuando el inventario y los archivos cubran todos los destinos posibles. De lo contrario, omite esa opción. Una referencia ausente queda sin comprobar. El analizador no abre enlaces y solo mide los bytes de los archivos entregados.
- **Conversaciones.** Entrega una fila JSON por turno en orden cronológico con `thread`, `role` y `text`. Conserva los datos de autoría si los tienes. Un aviso sobre una corrección enlaza turnos para revisarlos. La cercanía entre dos mensajes no concede autorización.
- **Versiones.** Comprueba si una edición convierte un permiso en obligación. Añade `--tokens` seguido del recuento real de la segunda versión para solicitar una puntuación. Sin ese dato o con cobertura incompleta, la puntuación queda vacía.

Los cuatro informes JSON omiten el texto y las rutas. En cambio, la invocación directa con archivos, sin subcomando, muestra las rutas. La API en memoria puede contener el texto íntegro.

## Vuelve a lo que quedó fuera

En `audit` y `turns`, el apartado `review` recoge indicios pendientes. Muestra hasta veinte ubicaciones y da preferencia a las restricciones. Los totales incluyen los indicios que no aparecen en la lista. Revisa cada frase con su encabezado, sus ejemplos y las excepciones cercanas.

Para decidir qué conservar al acortar, puedes anotar una misma frase de varias maneras con `reviewWays`. Imagina un cartel que suele mostrar el horario en una sola línea.

| Lectura               | Pregunta que debes resolver                                           |
| --------------------- | --------------------------------------------------------------------- |
| `essence`             | ¿Qué información tiene que seguir viendo el lector?                   |
| `accident`            | ¿Podría cambiar el color sin afectar al horario?                      |
| `potency`             | ¿Cabría en una línea o ya lo has comprobado?                          |
| `act`                 | ¿En qué observación se ve que cabe?                                   |
| `habit`               | ¿Qué dos trabajos distintos respaldan que sea habitual?               |
| `law`                 | ¿Quién exige una línea y para qué carteles?                           |
| `prudentialException` | ¿Qué regla admite dos líneas el martes, por qué y con qué aprobación? |

`qualityRule` lleva estas comprobaciones a Doctor. La librería comprueba que aportaste los campos de evidencia. Tú valoras si bastan. Una costumbre observada no adquiere autoridad por anotarla.

## Qué saldría del equipo

El diagnóstico local funciona sin proveedor. Para una skill privada que debe quedarse en el equipo, termina aquí y contrasta las interpretaciones a mano con `evaluate`.

Si trabajas con otro material autorizado, distingue el alcance de las dos llamadas. `proposeDirective` envía al adaptador una frase independiente seleccionada. `readSkill` puede enviar la entrada completa al planificar, incluidos el código y los ejemplos, aunque después clasifique solo fragmentos pendientes. En una skill, descripción y cuerpo son entradas separadas.

Obtén permiso para el texto exacto antes de enviarlo. Limita las llamadas, revisa las citas junto al original y conserva las propuestas como pendientes hasta que una persona las apruebe mediante `approveDirective`. El consentimiento para enviar texto y la aprobación de una regla son decisiones distintas.
