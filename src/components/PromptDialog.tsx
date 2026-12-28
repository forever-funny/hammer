import React, { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

interface PromptDialogProps {
  title: string;
  label: string;
  initialValue?: string;
  confirmLabel?: string;
  onConfirm: (value: string) => void;
  onCancel: () => void;
}

export const PromptDialog: React.FC<PromptDialogProps> = ({
  title,
  label,
  initialValue = "",
  confirmLabel,
  onConfirm,
  onCancel,
}) => {
  const { t } = useTranslation();
  const [value, setValue] = useState(initialValue);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const submit = () => {
    const trimmed = value.trim();
    if (!trimmed) return;
    onConfirm(trimmed);
  };

  return (
    <div className="hm-modal-backdrop" onClick={onCancel}>
      <div
        className="hm-modal"
        style={{ width: 420 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="hm-modal-header">
          <span>{title}</span>
        </div>
        <div className="hm-modal-body" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <label style={{ fontSize: 12, color: "var(--text-primary)" }}>{label}</label>
          <input
            ref={inputRef}
            className="hm-input"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") submit();
              if (e.key === "Escape") onCancel();
            }}
          />
        </div>
        <div className="hm-modal-footer">
          <button type="button" className="hm-btn" onClick={onCancel}>
            {t("common.cancel")}
          </button>
          <button
            type="button"
            className="hm-btn hm-btn-primary"
            disabled={!value.trim()}
            onClick={submit}
          >
            {confirmLabel ?? t("common.confirm")}
          </button>
        </div>
      </div>
    </div>
  );
};
