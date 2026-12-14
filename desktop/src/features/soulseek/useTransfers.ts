import { useCallback, useState } from "react";
import { type Transfer, soulseekApi } from "@/features/soulseek/api";
import { useFeatures } from "@/lib/useFeatures";
import { usePolling } from "@/lib/usePolling";

const ACTIVE = ["queued", "downloading", "done"];

/** Downloads started in the app: every 1.5s while any is on its way, else
 *  every 10s (a local call). `waiting`: arrived in Staging, to check. */
export function useTransfers() {
  const { features } = useFeatures();
  const [items, setItems] = useState<Transfer[]>([]);
  const reload = useCallback(async () => {
    setItems(await soulseekApi.transfers());
  }, []);
  const active = items.filter((t) => ACTIVE.includes(t.state)).length;
  const waiting = items.filter((t) => t.state === "arrived").length;
  usePolling(reload, active ? 1500 : 10_000, {
    active: !!features.soulseek,
    immediate: true,
  });
  return { items, active, waiting, reload };
}

export type Transfers = ReturnType<typeof useTransfers>;
