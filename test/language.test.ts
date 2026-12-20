import test from "node:test";
import assert from "node:assert/strict";
import { compilePrompt } from "../src/compiler.ts";

function warnings(text: string) {
  const entry = { id: "x", kind: "prompt", source: { path: "x", line: 1, column: 1 }, holes: 0, text };
  const result = compilePrompt(entry);
  return {
    unresolved: result.coverage.unresolved,
    language: result.diagnostics.filter((d) => d.code === "compiler.language"),
  };
}

const spanish = [
  "Nunca envíes los datos del cliente a un servicio externo sin la aprobación del equipo.",
  "Antes de publicar la versión, revisa que las pruebas pasen en todos los entornos.",
  "Si el usuario pide ayuda con la facturación, responde con el enlace de la guía.",
  "Debes confirmar los cambios con el responsable antes de borrar la rama.",
].join("\n");

test("warns once with the unresolved count for a Spanish file", () => {
  const { language, unresolved } = warnings(spanish);
  assert.equal(language.length, 1);
  assert.ok(unresolved > 0);
  assert.equal(
    language[0].message,
    `This file does not look like English; Aunque reads English only, so ${unresolved} instructions were not read.`,
  );
});

test("warns for a German file", () => {
  const { language } = warnings(
    [
      "Sende niemals die Daten der Kunden an einen externen Dienst ohne die Freigabe des Teams.",
      "Vor dem Veröffentlichen muss der Entwickler prüfen, ob die Tests in allen Umgebungen laufen.",
      "Wenn der Benutzer Hilfe mit der Abrechnung braucht, antworte mit dem Link zur Anleitung.",
    ].join("\n"),
  );
  assert.equal(language.length, 1);
});

test("does not warn for English", () => {
  const { language } = warnings(
    "Never send customer data to an external service. Before you publish, run the tests. If the user asks about billing, link the guide.",
  );
  assert.deepEqual(language, []);
});

test("does not warn for English with a few foreign words or names", () => {
  const { language } = warnings(
    "Ask José before you publish the ñandú package, and never rename the café module unless the team of Señora Núñez agrees. Run the tests when the build is done.",
  );
  assert.deepEqual(language, []);
});

test("ignores code blocks and urls in another language", () => {
  const code = Array.from({ length: 12 }, () => "// nunca envíes los datos de la cuenta si el usuario no es el que debe").join("\n");
  const { language } = warnings(
    `Never send customer data to an external service. See https://example.com/de/la/que/el/los for details.\n\n\`\`\`js\n${code}\n\`\`\`\n\nRun the tests before you publish.`,
  );
  assert.deepEqual(language, []);
});

test("does not warn for a short text", () => {
  assert.deepEqual(warnings("Nunca envíes los datos.").language, []);
});

test("does not count repeated English Do instructions as Portuguese", () => {
  assert.deepEqual(warnings("Do regular backups. Do daily checks. Do manual reviews. Do weekly audits.").language, []);
});

test("ignores inline code with matching backtick runs", () => {
  for (const delimiter of ["`", "``"]) {
    assert.deepEqual(warnings("See " + delimiter + spanish.replaceAll("\n", " ") + delimiter + " here.").language, []);
  }
});
