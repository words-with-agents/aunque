---
title: ¿Cuándo puede Sofía repetir una revisión?
description: Cambia una sola hipótesis para separar tres conflictos posibles de una contradicción inevitable.
navigation.title: El caso de Sofía
navigation.order: 4
---

Un botón dice «Continuar». Cicerón, el especialista que revisa si la pantalla se entiende, advierte que nadie sabe qué ocurrirá al pulsarlo. Kondo ayuda a quitar un texto redundante. El botón pasa a decir «Descargar PDF». Ahora falta comprobar si queda claro **qué archivo** se descargará.

¿Puede Sofía pedirle a Cicerón que vuelva a mirar la pantalla? Para contestar hay que separar dos acciones. Una es cargar a un especialista. La otra es pedirle que revise algo. Si sigue disponible, puede hacer la segunda revisión sin repetir la carga.

## Fija qué significa una pasada

Supón que el especialista ya no está disponible, que la guía exige revisar el cambio y que las dos instrucciones tienen la misma prioridad. La segunda revisión requiere cargarlo de nuevo. Cambia solo cuánto dura una pasada.

```js
import { evaluate } from "@words-with-agents/prompts";

const decisions = evaluate({
  action: "load the same specialist again",
  scenarios: [
    { id: "whole-task", inScope: true },
    { id: "per-version", inScope: true },
  ],
  rules: [
    { id: "load-limit", norm: "mustNot", rank: 1, cases: ["whole-task"] },
    { id: "review-change", norm: "must", rank: 1, cases: ["whole-task", "per-version"] },
  ],
});
console.table(decisions);
```

Si una pasada abarca todo el encargo, la carga es obligatoria y está prohibida. Aparece `conflict`. Si cada versión abre una pasada, el límite de la anterior ya no bloquea la carga. Aparece `clear`. Hemos escrito a mano dos interpretaciones de la misma situación.

Con Hegel cambia la pregunta. Antes de programar interesa saber cómo generan archivos las demás pantallas. Después toca averiguar si el cambio reutiliza ese código. Solo el cambio real permite responder a la segunda pregunta.

Una posible redacción, si el objetivo es evitar trabajo repetido, sería la siguiente.

```text
Do not repeat a review of the same version for the same question.
If the version or the question changes, you may ask the specialist again.
```

## La descarga ya funciona

El usuario pidió poder descargar el informe y dejó la optimización para otro día. Abres el PDF correcto. Una tabla presenta el orden habitual de las fases. Si la fila obliga a completarlas todas, seguirías optimizando aunque el encargo ya esté resuelto. Si solo ordena el trabajo solicitado, paras aquí.

```text
Follow the listed order for the requested phases.
If the user only asked for a working download, verify it and stop.
```

En cambio, reservar al usuario el inicio de una tarea concreta es compatible con una regla general de carga si esa tarea queda expresamente excluida. Ese caso sirve de control. Un análisis que marca cualquier excepción como conflicto también se equivoca.

## Qué encontró Doctor

En la revisión de referencia de Sofía (`a4702de`), Doctor separó la descripción, el cuerpo y la guía de fases. En la base `ccb96fc` contó **0 directivas, 111 fragmentos pendientes y 38 excluidos**. La restricción de carga quedó pendiente y la fila de la tabla quedó excluida. Juntarlas en un ámbito común no recuperó las instrucciones que faltaban. El análisis alternativo de `audit` solo reconoció una instrucción, sin pareja para comparar.

En la revisión documentada con `fa90a03`, Lean comprobó 14 casos preparados a mano. Los tres choques, dos por repetición y uno por el alcance del encargo, dependían de la interpretación más estricta. El botón y el PDF ilustran el problema. No se ejecutó la skill para observar la conducta de los especialistas.

**Propuesta en estudio.** Se quiere conservar la procedencia de las filas y sus encabezados, distinguir frecuencia, orden y autoridad, y comparar las lecturas por tarea y por versión. Reconocer una fila deja pendiente decidir si expresa una obligación o un ejemplo.
