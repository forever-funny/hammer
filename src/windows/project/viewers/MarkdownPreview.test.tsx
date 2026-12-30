import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@/i18n";
import { MarkdownPreview } from "./MarkdownPreview";

vi.mock("@tauri-apps/plugin-opener", () => ({
  openUrl: vi.fn(),
}));

vi.mock("mermaid", () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn().mockResolvedValue({ svg: "<svg></svg>" }),
  },
}));

vi.mock("@/ipc/client", () => ({
  api: {
    fsAbsPath: vi.fn().mockResolvedValue("C:\\demo\\img.png"),
  },
  toAssetUrl: (p: string) => `asset://${p}`,
}));

describe("MarkdownPreview outline", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("does not render outline panel by default when outlineOpen is false", async () => {
    render(
      <MarkdownPreview
        scope={{ file: "f1" }}
        relPath=""
        text={"# 标题一\n\n## 标题二\n"}
        outlineOpen={false}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("标题一")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("md-outline-panel")).toBeNull();
  });

  it("renders hierarchical outline, jumps on click, and closes via header button", async () => {
    const onCloseOutline = vi.fn();
    const onSelectHeadingLine = vi.fn();

    render(
      <MarkdownPreview
        scope={{ file: "f1" }}
        relPath=""
        text={[
          "## 第一节",
          "",
          "正文内容",
          "",
          "### 1.1 子节",
          "",
          "## 第二节",
        ].join("\n")}
        outlineOpen
        onCloseOutline={onCloseOutline}
        onSelectHeadingLine={onSelectHeadingLine}
      />,
    );

    const panel = await screen.findByTestId("md-outline-panel");
    expect(panel).toBeInTheDocument();

    const firstBtn = screen.getByTestId("md-outline-item-第一节");
    const subBtn = screen.getByTestId("md-outline-item-11-子节");
    const secondBtn = screen.getByTestId("md-outline-item-第二节");

    // Relative indent: H2 is top level (10px), H3 is indented one step (24px)
    expect(firstBtn.style.paddingLeft).toBe("10px");
    expect(subBtn.style.paddingLeft).toBe("24px");

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "第二节" })).toBeInTheDocument();
    });

    fireEvent.click(secondBtn);
    expect(secondBtn).toHaveAttribute("data-active", "true");
    expect(onSelectHeadingLine).toHaveBeenCalledWith(7);

    fireEvent.click(screen.getByTestId("md-outline-close"));
    expect(onCloseOutline).toHaveBeenCalledTimes(1);
  });

  it("shows empty notice when document has no headings", () => {
    render(
      <MarkdownPreview
        scope={{ file: "f1" }}
        relPath=""
        text="这是一段没有标题的普通正文。"
        outlineOpen
      />,
    );

    expect(screen.getByTestId("md-outline-empty")).toHaveTextContent("当前文档暂无标题");
  });

  it("renders outline on the right side and widens when dragging resizer left", async () => {
    const { container } = render(
      <MarkdownPreview
        scope={{ file: "f1" }}
        relPath=""
        text={"# 标题一\n\n正文\n"}
        outlineOpen
      />,
    );

    const panel = await screen.findByTestId("md-outline-panel");
    const wrapper = container.querySelector(".hm-markdown-container");
    expect(wrapper?.lastElementChild).toBe(panel);

    const initialWidth = Number.parseInt(panel.style.width, 10);
    const resizer = screen.getByTestId("md-outline-resizer");
    fireEvent.mouseDown(resizer, { clientX: 500 });
    fireEvent.mouseMove(window, { clientX: 460 });
    fireEvent.mouseUp(window);

    expect(Number.parseInt(panel.style.width, 10)).toBe(initialWidth + 40);
  });
});
