import { createRequire } from "node:module";
import type * as jsonc from "jsonc-parser";
import type * as yaml from "yaml";

const require = createRequire(import.meta.url);
let jsoncMod: typeof jsonc | undefined;
let yamlMod: typeof yaml | undefined;

export function loadJsonc(): typeof jsonc {
  return (jsoncMod ??= require("jsonc-parser"));
}

export function loadYaml(): typeof yaml {
  return (yamlMod ??= require("yaml"));
}
