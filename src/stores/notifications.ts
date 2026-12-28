import { create } from "zustand";

export type NotificationLevel = "info" | "success" | "warning" | "error";

export interface NotificationAction {
  label: string;
  primary?: boolean;
  onClick: () => void | Promise<void>;
}

export interface NotificationItem {
  id: string;
  level: NotificationLevel;
  title: string;
  detail?: string;
  timestamp: string;
  dismissed: boolean;
  actions?: NotificationAction[];
  persistent?: boolean;
}

export interface PushNotificationOptions {
  actions?: NotificationAction[];
  persistent?: boolean;
  dedupKey?: string;
}

interface NotificationState {
  items: NotificationItem[];
  historyOpen: boolean;
  push: (
    level: NotificationLevel,
    title: string,
    detail?: string,
    options?: PushNotificationOptions,
  ) => string;
  dismiss: (id: string) => void;
  clearHistory: () => void;
  setHistoryOpen: (open: boolean) => void;
}

let seq = 1;

export const useNotifications = create<NotificationState>((set, get) => ({
  items: [],
  historyOpen: false,
  push: (level, title, detail, options) => {
    const id = options?.dedupKey ? `ntf-key-${options.dedupKey}` : `ntf-${Date.now()}-${seq++}`;
    const now = new Date();
    const timestamp = now.toTimeString().slice(0, 8);
    const persistent = options?.persistent ?? (level === "error" || Boolean(options?.actions?.length));

    set((s) => ({
      items: [
        {
          id,
          level,
          title,
          detail,
          timestamp,
          dismissed: false,
          actions: options?.actions,
          persistent,
        },
        ...s.items.filter((it) => it.id !== id),
      ].slice(0, 100),
    }));

    if (!persistent) {
      setTimeout(() => {
        // Avoid dismissing if replaced by a newer item with same dedupKey
        const cur = get().items.find((it) => it.id === id);
        if (cur && !cur.persistent) {
          set((s) => ({
            items: s.items.map((it) =>
              it.id === id ? { ...it, dismissed: true } : it,
            ),
          }));
        }
      }, 4500);
    }
    return id;
  },
  dismiss: (id) =>
    set((s) => ({
      items: s.items.map((it) =>
        it.id === id ? { ...it, dismissed: true } : it,
      ),
    })),
  clearHistory: () => set({ items: [] }),
  setHistoryOpen: (open) => set({ historyOpen: open }),
}));
