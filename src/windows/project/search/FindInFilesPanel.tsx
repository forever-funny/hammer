import React, { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useStore } from "zustand";
import { Search, Square } from "lucide-react";
import { api, events, parseAppError } from "@/ipc/client";
import type { TextMatch } from "@/ipc/types";
import type { ProjectStoreApi } from "@/stores/projectStoreFactory";
import { useNotifications } from "@/stores/notifications";

interface Props {
  store: ProjectStoreApi;
  gitAvailable: boolean;
}

export const FindInFilesPanel: React.FC<Props> = ({ store, gitAvailable }) => {
  const { t } = useTranslation();
  const projectId = useStore(store, (s) => s.projectId);
  const openFile = useStore(store, (s) => s.openFile);

  const [query, setQuery] = useState("");
  const [fileGlob, setFileGlob] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [includeIgnored, setIncludeIgnored] = useState(false);

  const [searching, setSearching] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const [results, setResults] = useState<TextMatch[]>([]);
  const activeSearchIdRef = useRef<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setResults([]);
    setSearching(false);
    setTruncated(false);
    activeSearchIdRef.current = null;
  }, [projectId]);

  useEffect(() => {
    inputRef.current?.focus();
    const unlistenPromise = events.onSearchResult((ev) => {
      if (ev.projectId !== projectId || ev.searchId !== activeSearchIdRef.current) return;
      if (ev.matches.length > 0) {
        setResults((prev) => [...prev, ...ev.matches]);
      }
      if (ev.done) {
        setSearching(false);
        setTruncated(ev.truncated);
      }
    });
    return () => {
      void unlistenPromise.then((fn) => fn());
    };
  }, [projectId]);

  const runSearch = async () => {
    if (!query.trim()) return;
    if (activeSearchIdRef.current) {
      void api.searchCancel(projectId, activeSearchIdRef.current);
    }
    setResults([]);
    setTruncated(false);
    setSearching(true);
    try {
      const sid = await api.searchText(projectId, query, {
        caseSensitive,
        wholeWord,
        useRegex,
        includeIgnored,
        fileGlob: fileGlob.trim() || null,
        maxResults: 2000,
      });
      activeSearchIdRef.current = sid;
    } catch (err) {
      setSearching(false);
      const appErr = parseAppError(err);
      useNotifications.getState().push("error", appErr.message, appErr.detail ?? undefined);
    }
  };

  const stopSearch = () => {
    if (activeSearchIdRef.current) {
      void api.searchCancel(projectId, activeSearchIdRef.current);
      setSearching(false);
    }
  };

  const virtualizer = useVirtualizer({
    count: results.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 24,
    overscan: 20,
  });

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", background: "var(--bg-base)" }}>
      <div
        style={{
          padding: "6px 10px",
          background: "var(--bg-panel-header)",
          borderBottom: "1px solid var(--border-subtle)",
          display: "flex",
          alignItems: "center",
          gap: 6,
          flexWrap: "wrap",
        }}
      >
        <input
          ref={inputRef}
          className="hm-input"
          style={{ width: 240 }}
          placeholder={t("search.findTextPlaceholder")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void runSearch();
          }}
        />
        <input
          className="hm-input"
          style={{ width: 150 }}
          placeholder={t("search.fileFilterPlaceholder")}
          value={fileGlob}
          onChange={(e) => setFileGlob(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void runSearch();
          }}
        />
        <button
          type="button"
          className={`hm-btn${caseSensitive ? " hm-btn-primary" : ""}`}
          style={{ height: 24, padding: "0 7px" }}
          title={t("search.caseSensitive")}
          onClick={() => setCaseSensitive((v) => !v)}
        >
          Aa
        </button>
        <button
          type="button"
          className={`hm-btn${wholeWord ? " hm-btn-primary" : ""}`}
          style={{ height: 24, padding: "0 7px" }}
          title={t("search.wholeWord")}
          onClick={() => setWholeWord((v) => !v)}
        >
          \b
        </button>
        <button
          type="button"
          className={`hm-btn${useRegex ? " hm-btn-primary" : ""}`}
          style={{ height: 24, padding: "0 7px" }}
          title={t("search.useRegex")}
          onClick={() => setUseRegex((v) => !v)}
        >
          .*
        </button>
        {gitAvailable && (
          <label style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 11, color: "var(--text-secondary)" }}>
            <input
              type="checkbox"
              checked={includeIgnored}
              onChange={(e) => setIncludeIgnored(e.target.checked)}
            />
            {t("search.includeIgnored")}
          </label>
        )}

        {searching ? (
          <button
            type="button"
            className="hm-btn hm-btn-danger"
            style={{ height: 24 }}
            onClick={stopSearch}
          >
            <Square size={11} />
            {t("search.stopSearch")}
          </button>
        ) : (
          <button
            type="button"
            className="hm-btn hm-btn-primary"
            style={{ height: 24 }}
            onClick={() => void runSearch()}
          >
            <Search size={12} />
            {t("common.search")}
          </button>
        )}

        <span style={{ marginLeft: "auto", fontSize: 11, color: "var(--text-secondary)" }}>
          {searching
            ? `${t("search.searching")} (${results.length})`
            : results.length > 0
              ? `${t("search.foundCount", { count: results.length })}${truncated ? t("search.truncatedNote") : ""}`
              : ""}
        </span>
      </div>

      <div ref={scrollRef} style={{ flex: 1, overflow: "auto", position: "relative" }}>
        {results.length === 0 && !searching ? (
          <div style={{ padding: 20, textAlign: "center", color: "var(--text-muted)", fontSize: 12 }}>
            {t("search.noTextMatches")}
          </div>
        ) : (
          <div style={{ height: `${virtualizer.getTotalSize()}px`, position: "relative" }}>
            {virtualizer.getVirtualItems().map((vItem) => {
              const m = results[vItem.index];
              return (
                <div
                  key={`${m.relPath}:${m.lineNumber}:${vItem.index}`}
                  onClick={() =>
                    void openFile(m.relPath, { line: m.lineNumber, column: m.column })
                  }
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: 24,
                    transform: `translateY(${vItem.start}px)`,
                    display: "flex",
                    alignItems: "center",
                    gap: 10,
                    padding: "0 12px",
                    cursor: "pointer",
                    fontSize: 12,
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = "var(--bg-hover)")}
                  onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                >
                  <span
                    style={{
                      color: "var(--git-modified)",
                      minWidth: 210,
                      maxWidth: 280,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      flexShrink: 0,
                    }}
                    title={m.relPath}
                  >
                    {m.relPath}:{m.lineNumber}
                  </span>
                  <span
                    style={{
                      fontFamily: "var(--font-mono)",
                      fontSize: 11.5,
                      color: "var(--text-primary)",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {m.lineText.trim()}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
