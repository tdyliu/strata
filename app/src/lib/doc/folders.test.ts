import { describe, expect, it } from "vitest";
import type { LibFolder } from "./io";
import { folderTemplate } from "./folders";

const root = "C:\\N";
const f = (path: string, parent: string, template: string | null = null): LibFolder => ({ path, parent, name: path, color: null, template });
const folders = [f("C:\\N\\School", root, "lined"), f("C:\\N\\School\\Maths", "C:\\N\\School", "grid"), f("C:\\N\\School\\Art", "C:\\N\\School")];

describe("folderTemplate", () => {
  it("inherits from the nearest ancestor", () => {
    expect(folderTemplate(folders, root, "C:\\N\\School\\Art")).toBe("lined");
    expect(folderTemplate(folders, root, "C:\\N\\School\\Art\\pic.pdf")).toBe("lined");
  });

  it("uses a subfolder's own", () => {
    expect(folderTemplate(folders, root, "C:\\N\\School\\Maths")).toBe("grid");
  });

  it("is the app default outside the library or without one", () => {
    expect(folderTemplate(folders, root, "D:\\elsewhere\\x.pdf")).toBe("blank");
    expect(folderTemplate(folders, root, root)).toBe("blank");
    expect(folderTemplate(folders, root, null)).toBe("blank");
  });
});
