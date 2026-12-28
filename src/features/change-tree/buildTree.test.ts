import { describe, expect, it } from "vitest";
import { buildChangeSectionTree } from "./buildTree";
import type { StatusEntry } from "@/ipc/types";

function entry(path: string, status: StatusEntry["status"] = "modified"): StatusEntry {
  return {
    path,
    origPath: null,
    status,
    indexCode: ".",
    worktreeCode: "M",
    isUntracked: status === "untracked",
    isStaged: false,
  };
}

describe("buildChangeSectionTree (F-CMT-02..05)", () => {
  it("compacts single-child directory chains when grouped by directory", () => {
    const entries = [
      entry("src/main/java/com/acme/UserService.java"),
      entry("src/main/java/com/acme/UserDto.java", "added"),
    ];
    const root = buildChangeSectionTree({
      sectionId: "changes",
      sectionLabel: "变更",
      entries,
      checkedPaths: new Set([entries[0].path]),
      groupBy: { directory: true, module: false },
      modules: [],
      rootModuleLabel: "项目根",
    });

    expect(root.fileCount).toBe(2);
    expect(root.checkState).toBe("indeterminate");
    expect(root.children).toHaveLength(1);
    expect(root.children[0].kind).toBe("dir");
    expect(root.children[0].label).toBe("src/main/java/com/acme");
    expect(root.children[0].checkState).toBe("indeterminate");
    expect(root.children[0].children.map((c) => c.label)).toEqual([
      "UserDto.java",
      "UserService.java",
    ]);
  });

  it("stacks module + directory grouping and disambiguates duplicate module names", () => {
    const entries = [
      entry("services/auth/core/src/a.rs"),
      entry("services/billing/core/src/b.rs"),
      entry("README.md"),
    ];
    const root = buildChangeSectionTree({
      sectionId: "changes",
      sectionLabel: "变更",
      entries,
      checkedPaths: new Set(entries.map((e) => e.path)),
      groupBy: { directory: true, module: true },
      modules: ["", "services/auth/core", "services/billing/core"],
      rootModuleLabel: "项目根",
    });

    expect(root.checkState).toBe("checked");
    expect(root.children.map((m) => m.kind)).toEqual(["module", "module", "module"]);
    expect(root.children[0].label).toBe("项目根");
    expect(root.children[1].label).toBe("core");
    expect(root.children[1].sublabel).toBe("services/auth/core");
    expect(root.children[2].label).toBe("core");
    expect(root.children[2].sublabel).toBe("services/billing/core");
  });

  it("renders flat list with parent path sublabel when neither grouping is enabled", () => {
    const entries = [entry("pkg/web/App.tsx"), entry("index.html")];
    const root = buildChangeSectionTree({
      sectionId: "changes",
      sectionLabel: "变更",
      entries,
      checkedPaths: new Set(),
      groupBy: { directory: false, module: false },
      modules: [],
      rootModuleLabel: "项目根",
    });

    expect(root.checkState).toBe("unchecked");
    expect(root.children.every((c) => c.kind === "file")).toBe(true);
    expect(root.children[0].label).toBe("App.tsx");
    expect(root.children[0].sublabel).toBe("pkg/web");
  });
});
