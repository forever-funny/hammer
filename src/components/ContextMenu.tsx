import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check } from "lucide-react";

export interface ContextMenuItem {
  id: string;
  label?: string;
  shortcut?: string;
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
  onClick?: () => void;
}

interface Props {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
}

export const ContextMenu: React.FC<Props> = ({ x, y, items, onClose }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>(() => ({
    left: Math.max(8, Math.min(x, window.innerWidth - 220)),
    top: Math.max(8, Math.min(y, window.innerHeight - Math.min(items.length * 30 + 16, 360))),
  }));

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
    const maxTop = Math.max(8, window.innerHeight - rect.height - 8);
    const nextLeft = Math.max(8, Math.min(x, maxLeft));
    const nextTop = Math.max(8, Math.min(y, maxTop));
    setPos((prev) =>
      prev.left === nextLeft && prev.top === nextTop ? prev : { left: nextLeft, top: nextTop },
    );
  }, [x, y, items]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const menu = (
    <div ref={ref} className="hm-menu" style={{ left: pos.left, top: pos.top }}>
      {items.map((item) =>
        item.separator ? (
          <div key={item.id} className="hm-menu-sep" />
        ) : (
          <button
            key={item.id}
            type="button"
            className={`hm-menu-item${item.danger ? " danger" : ""}`}
            aria-pressed={item.checked}
            disabled={item.disabled}
            onClick={() => {
              onClose();
              item.onClick?.();
            }}
          >
            <span>{item.label}</span>
            {item.checked !== undefined ? (
              item.checked ? (
                <Check size={13} color="var(--accent)" aria-hidden="true" />
              ) : null
            ) : (
              item.shortcut && (
                <span style={{ color: "var(--text-muted)", fontSize: 11 }}>{item.shortcut}</span>
              )
            )}
          </button>
        ),
      )}
    </div>
  );

  return createPortal(menu, document.body);
};
