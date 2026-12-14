import { useEffect, useState } from "react";
import { readStored, writeStored } from "./stored";

/** useState for a choice that's remembered across launches. */
export function useStoredState<T extends string>(
  key: string,
  fallback: T,
  allowed?: readonly T[],
) {
  const [value, setValue] = useState<T>(() =>
    readStored(localStorage, key, fallback, allowed),
  );
  useEffect(() => writeStored(localStorage, key, value), [key, value]);
  return [value, setValue] as const;
}

/** useState for an on/off choice that's remembered across launches. */
export function useStoredFlag(key: string, fallback: boolean) {
  const [value, setValue] = useStoredState<"1" | "0">(
    key,
    fallback ? "1" : "0",
    ["1", "0"],
  );
  return [value === "1", (on: boolean) => setValue(on ? "1" : "0")] as const;
}
