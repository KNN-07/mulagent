import { expect, it } from "vite-plus/test";

import { researchFilesSearch } from "./researchFilesSearch";

it.each([
  "../secret.txt",
  "src/../../secret.txt",
  "src\\..\\secret.txt",
  "/etc/passwd",
  "~/.ssh/id_ed25519",
  "\\Windows\\win.ini",
  "\\\\host\\share",
  "C:\\secret.txt",
  "C:secret.txt",
  "notes.md\0.png",
])("ignores a linked path outside the project: %j", (file) => {
  expect(researchFilesSearch({ file })).toEqual({ file: undefined });
});

it("keeps a project path, including names that only look like a parent folder", () => {
  expect(researchFilesSearch({ file: "runs/..cache/a..b.ipynb" })).toEqual({
    file: "runs/..cache/a..b.ipynb",
  });
});
