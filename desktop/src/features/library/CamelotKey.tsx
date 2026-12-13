import { cn } from "@/lib/utils";

/** A Camelot key ("8A") as a chip coloured by its place on the wheel, as DJ
 *  software shows it: neighbours (±1, or A/B on one number) mix in key. */
export function CamelotKey({
  code,
  estimated,
}: {
  code: string;
  estimated?: boolean;
}) {
  const n = parseInt(code, 10);
  const hue = Number.isFinite(n) ? ((n - 1) * 30 + 150) % 360 : 0;
  return (
    <span
      title={
        estimated
          ? `${code}: estimated from the audio (the file has no key tag)`
          : code
      }
      className={cn(
        "inline-block min-w-[2.25rem] rounded px-1.5 py-px text-center text-[11px] font-semibold tabular-nums",
        estimated && "border border-dashed border-current/50 opacity-80",
      )}
      style={{
        color: `hsl(${hue} 80% 72%)`,
        backgroundColor: `hsl(${hue} 60% 50% / 0.16)`,
      }}
    >
      {code}
    </span>
  );
}

/** Sort order on the wheel: 1A, 1B, 2A, … 12B. */
export function camelotOrder(code: string): number {
  const n = parseInt(code, 10);
  return n * 2 + (code.toUpperCase().endsWith("B") ? 1 : 0);
}
