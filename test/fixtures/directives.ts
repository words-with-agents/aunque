import type { Norm } from "../../src/logic.ts";

export type Reading = {
  norm: Norm;
  action: string;
  guard?: [atom: string, positive: boolean, exception: boolean];
  time?: [relation: "before" | "after" | "until", target: string, event: boolean];
};

export type Sample = [language: "en" | "es", text: string, ...expected: Reading[]];

// Each row has one vote. An empty answer means no executable instruction.
export const samples: Sample[] = [
  ["en", "Review the invoice.", {norm:"must", action:"review the invoice"}],
  ["es", "Revisa la factura.", {norm:"must", action:"revisar la factura"}],
  ["en", "Do not send the parcel.", {norm:"mustNot", action:"send the parcel"}],
  ["es", "No envíes el paquete.", {norm:"mustNot", action:"enviar el paquete"}],
  ["en", "You may omit the title.", {norm:"may", action:"omit the title"}],
  ["es", "Puedes omitir el título.", {norm:"may", action:"omitir el título"}],
  ["en", "You need not save the receipt.", {norm:"needNot", action:"save the receipt"}],
  ["es", "No hace falta guardar el recibo.", {norm:"needNot", action:"guardar el recibo"}],
  ["en", "Never forget to close the form.", {norm:"must", action:"close the form"}],
  ["es", "No te olvides de cerrar el formulario.", {norm:"must", action:"cerrar el formulario"}],
  ["en", "Call readID.", {norm:"must", action:"call readID"}],
  ["es", "Abre ListaQ.", {norm:"must", action:"abrir ListaQ"}],
  ["en", "If approved, publish the agenda.", {norm:"must", action:"publish the agenda", guard:["approved",true,false]}],
  ["es", "Si hay permiso, publica la agenda.", {norm:"must", action:"publicar la agenda", guard:["hay permiso",true,false]}],
  ["en", "If not active, do not edit the entry.", {norm:"mustNot",action:"edit the entry",guard:["active",false,false]}],
  ["es", "Si no hay cupo, no añadas nombres.", {norm:"mustNot",action:"añadir nombres",guard:["hay cupo",false,false]}],
  ["en", "Never remove the row unless archived.", {norm:"mustNot", action:"remove the row", guard:["archived",false,true]}],
  ["es", "No borres la fila salvo que esté archivada.", {norm:"mustNot", action:"borrar la fila", guard:["esté archivada",false,true]}],
  ["en", "You may use the logo when invited.", {norm:"may", action:"use the logo", guard:["invited",true,false]}],
  ["es", "Puedes usar el sello cuando haya espacio.", {norm:"may", action:"usar el sello", guard:["haya espacio",true,false]}],
  ["en", "If online:\n\n- Send the order.", {norm:"must", action:"send the order", guard:["online",true,false]}],
  ["es", "Si hay dudas:\n\n- Pregunta al editor.", {norm:"must", action:"preguntar al editor", guard:["hay dudas",true,false]}],
  ["en", "Before opening the box, check the label.", {norm:"must",action:"check the label",time:["before","open the box",false]}],
  ["es", "Antes de abrir la caja, comprueba la etiqueta.", {norm:"must",action:"comprobar la etiqueta",time:["before","abrir la caja",false]}],
  ["en", "After sending the letter, save a copy.", {norm:"must",action:"save a copy",time:["after","send the letter",false]}],
  ["es", "Después de enviar la carta, guarda una copia.", {norm:"must",action:"guardar una copia",time:["after","enviar la carta",false]}],
  ["en", "Do not publish until the owner agrees.", {norm:"mustNot",action:"publish",time:["until","the owner agrees",true]}],
  ["es", "No publiques hasta que lo autoricen.", {norm:"mustNot",action:"publicar",time:["until","lo autoricen",true]}],
  ["en", "Verify the amount before approving the order.", {norm:"must",action:"verify the amount",time:["before","approve the order",false]}],
  ["es", "Verifica el importe antes de aprobar el pedido.", {norm:"must",action:"verificar el importe",time:["before","aprobar el pedido",false]}],
  ["en", "Review the plan and update the calendar.", {norm:"must",action:"review the plan"}, {norm:"must",action:"update the calendar"}],
  ["es", "Revisa el plan y actualiza el calendario.", {norm:"must",action:"revisar el plan"}, {norm:"must",action:"actualizar el calendario"}],
  ["en", "You must annotate the drawing.", {norm:"must",action:"annotate the drawing"}],
  ["es", "Debes anotar el dibujo.", {norm:"must",action:"anotar el dibujo"}],
  ["en", "Never overwrite the index.", {norm:"mustNot",action:"overwrite the index"}],
  ["es", "Está prohibido sobrescribir el índice.", {norm:"mustNot",action:"sobrescribir el índice"}],
  ["en", "Only if reviewed, send the draft.", {norm:"mustNot",action:"send the draft",guard:["reviewed",false,false]}],
  ["es", "Solo si hay permiso, abre la carpeta.", {norm:"mustNot",action:"abrir la carpeta",guard:["hay permiso",false,false]}],
  ["en", "For each chapter, write a summary.", {norm:"must",action:"write a summary",guard:["for each chapter",true,false]}],
  ["es", "Por cada capítulo, escribe un resumen.", {norm:"must",action:"escribir un resumen",guard:["por cada capítulo",true,false]}],
  ["en", "Did you save the order?"],
  ["es", "¿Ya has revisado el correo?"],
  ["en", "You may have saved the file."],
  ["es", "Puedes haber cambiado la fecha."],
  ["en", "Read access is disabled."],
  ["es", "No hay más facturas."],
  ["en", "Perhaps we should edit the notes."],
  ["es", "A lo mejor podemos eliminar el archivo."],
  ["en", "> Save the printout."],
  ["es", "«Borra la carpeta.»"],
  ["en", "Example: Never send the letter."],
  ["es", "## Ejemplos\nComprueba el recibo."],
  ["en", "~~~\nRun all tests.\n~~~"],
  ["es", "<!-- Cierra el formulario. -->"],
  ["en", "- [x] Review the order."],
  ["es", "- [x] Envía el pedido."],
  ["en", "Before opening the store, the manager was away."],
  ["es", "Antes de llegar, el paquete estaba dañado."],
  ["en", "You can probably see the changes."],
  ["es", "No sé si quiero publicar el informe."],
];
