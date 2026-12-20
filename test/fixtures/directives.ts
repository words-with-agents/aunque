import type { Norm } from "../../src/logic.ts";

export type Reading = {
  norm: Norm;
  action: string;
  guard?: [atom: string, positive: boolean, exception: boolean];
  time?: [relation: "before" | "after" | "until", target: string, event: boolean];
};

export type Sample = [language: "en", text: string, ...expected: Reading[]];

// Each row has one vote. An empty answer means no executable instruction.
export const samples: Sample[] = [
  ["en", "Review the invoice.", {norm:"must", action:"review the invoice"}],
  ["en", "Do not send the parcel.", {norm:"mustNot", action:"send the parcel"}],
  ["en", "You may omit the title.", {norm:"may", action:"omit the title"}],
  ["en", "You need not save the receipt.", {norm:"needNot", action:"save the receipt"}],
  ["en", "Never forget to close the form.", {norm:"must", action:"close the form"}],
  ["en", "Call readID.", {norm:"must", action:"call readID"}],
  ["en", "If approved, publish the agenda.", {norm:"must", action:"publish the agenda", guard:["approved",true,false]}],
  ["en", "If not active, do not edit the entry.", {norm:"mustNot",action:"edit the entry",guard:["active",false,false]}],
  ["en", "Never remove the row unless archived.", {norm:"mustNot", action:"remove the row", guard:["archived",false,true]}],
  ["en", "You may use the logo when invited.", {norm:"may", action:"use the logo", guard:["invited",true,false]}],
  ["en", "If online:\n\n- Send the order.", {norm:"must", action:"send the order", guard:["online",true,false]}],
  ["en", "Before opening the box, check the label.", {norm:"must",action:"check the label",time:["before","open the box",false]}],
  ["en", "After sending the letter, save a copy.", {norm:"must",action:"save a copy",time:["after","send the letter",false]}],
  ["en", "Do not publish until the owner agrees.", {norm:"mustNot",action:"publish",time:["until","the owner agrees",true]}],
  ["en", "Verify the amount before approving the order.", {norm:"must",action:"verify the amount",time:["before","approve the order",false]}],
  ["en", "Review the plan and update the calendar.", {norm:"must",action:"review the plan"}, {norm:"must",action:"update the calendar"}],
  ["en", "You must annotate the drawing.", {norm:"must",action:"annotate the drawing"}],
  ["en", "Never overwrite the index.", {norm:"mustNot",action:"overwrite the index"}],
  ["en", "Only if reviewed, send the draft.", {norm:"mustNot",action:"send the draft",guard:["reviewed",false,false]}],
  ["en", "For each chapter, write a summary.", {norm:"must",action:"write a summary",guard:["for each chapter",true,false]}],
  ["en", "Did you save the order?"],
  ["en", "You may have saved the file."],
  ["en", "Read access is disabled."],
  ["en", "Perhaps we should edit the notes."],
  ["en", "> Save the printout."],
  ["en", "Example: Never send the letter."],
  ["en", "~~~\nRun all tests.\n~~~"],
  ["en", "- [x] Review the order."],
  ["en", "Before opening the store, the manager was away."],
  ["en", "You can probably see the changes."],
];
