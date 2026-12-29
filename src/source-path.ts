import { posix } from "node:path";

export function sourcePath(path: string) {
  return posix.normalize(path.replaceAll("\\", "/"));
}
