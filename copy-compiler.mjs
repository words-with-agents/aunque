import { copyFileSync } from "node:fs";

// The scanner uses noLib and noResolve. It needs the compiler, but none of tsc, tsserver or lib.*.d.ts.
const compiler = new URL(import.meta.resolve("typescript"));
copyFileSync(compiler, "dist/typescript.cjs");
for (const notice of ["LICENSE.txt", "ThirdPartyNoticeText.txt"]) {
  copyFileSync(new URL("../" + notice, compiler), "dist/typescript-" + notice);
}
