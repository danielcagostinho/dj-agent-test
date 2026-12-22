// Settings → Rekordbox → Playlists for Rekordbox: cue points the app finds in
// the audio for tracks Rekordbox doesn't have yet, which ones and their
// colours (dj_agent/cues.py).
import { Loader2 } from "lucide-react";
import {
  CUE_COLOURS,
  type CueColour,
  type CueKind,
  type CuePrefs,
  type RekordboxImport,
} from "@/features/rekordbox/api";

const KINDS: { kind: CueKind; label: string; hint: string }[] = [
  { kind: "start", label: "Start", hint: "The first bar of music" },
  { kind: "groove", label: "Groove", hint: "Where the bass comes in" },
  { kind: "buildup", label: "Build-up", hint: "Before each drop" },
  { kind: "drop", label: "Drop", hint: "The bass back after a breakdown" },
  { kind: "outro", label: "Outro", hint: "Where the bass leaves for good" },
];
const BARS: CuePrefs["buildup_bars"][] = [4, 8, 16, 32];

export function RekordboxCues({
  state,
  busy,
  onChange,
}: {
  state: RekordboxImport;
  busy: boolean;
  onChange: (prefs: CuePrefs) => void;
}) {
  const prefs = state.cues;
  const scan = state.cue_scan;
  const kind = (k: CueKind, change: Partial<CuePrefs["kinds"][CueKind]>) =>
    onChange({
      ...prefs,
      kinds: { ...prefs.kinds, [k]: { ...prefs.kinds[k], ...change } },
    });

  return (
    <div className="ml-7 mt-3">
      <label className="flex cursor-pointer items-start gap-2.5">
        <input
          type="checkbox"
          checked={prefs.on}
          disabled={busy}
          onChange={(e) => onChange({ ...prefs, on: e.target.checked })}
          className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[hsl(var(--primary))]"
        />
        <span>
          <span className="block text-sm text-foreground">
            Add cue points to tracks new to Rekordbox
          </span>
          <span className="mt-0.5 block text-xs text-muted-foreground">
            Found from the audio, on the beat, as hot cues A to H in time order.
            Rekordbox only takes cues for a track it doesn’t have yet, so tracks
            already in your collection keep theirs.
          </span>
        </span>
      </label>
      {prefs.on && (
        <div className="mt-2 space-y-1.5 pl-[26px]">
          {KINDS.map(({ kind: k, label, hint }) => (
            <div key={k} className="flex items-center gap-2.5 text-xs">
              <input
                type="checkbox"
                checked={prefs.kinds[k].on}
                disabled={busy}
                onChange={(e) => kind(k, { on: e.target.checked })}
                aria-label={label}
                className="h-3.5 w-3.5 shrink-0 cursor-pointer accent-[hsl(var(--primary))]"
              />
              <span
                className="h-3 w-3 shrink-0 rounded-sm"
                style={{ background: CUE_COLOURS[prefs.kinds[k].colour] }}
              />
              <span className="w-16 shrink-0 text-foreground">{label}</span>
              <span className="min-w-0 flex-1 truncate text-muted-foreground">
                {k === "buildup" ? (
                  <>
                    <select
                      value={prefs.buildup_bars}
                      disabled={busy}
                      onChange={(e) =>
                        onChange({
                          ...prefs,
                          buildup_bars: Number(
                            e.target.value,
                          ) as CuePrefs["buildup_bars"],
                        })
                      }
                      className="mr-1 rounded border border-border bg-background px-1 py-0.5 text-xs text-foreground"
                    >
                      {BARS.map((b) => (
                        <option key={b} value={b}>
                          {b} bars
                        </option>
                      ))}
                    </select>
                    before each drop
                  </>
                ) : (
                  hint
                )}
              </span>
              <div
                className="flex shrink-0 gap-1"
                role="radiogroup"
                aria-label={`${label} colour`}
              >
                {(Object.keys(CUE_COLOURS) as CueColour[]).map((c) => (
                  <button
                    key={c}
                    role="radio"
                    aria-checked={prefs.kinds[k].colour === c}
                    title={c[0].toUpperCase() + c.slice(1)}
                    disabled={busy}
                    onClick={() => kind(k, { colour: c })}
                    className={`h-4 w-4 rounded-full border-2 ${
                      prefs.kinds[k].colour === c
                        ? "border-foreground"
                        : "border-transparent opacity-60 hover:opacity-100"
                    }`}
                    style={{ background: CUE_COLOURS[c] }}
                  />
                ))}
              </div>
            </div>
          ))}
          <p className="pt-1 text-xs text-muted-foreground">
            Every drop gets a hot cue first, then start, groove, outro and
            build-ups; any that don’t fit on A to H are memory cues. Acapellas
            get none. Made for four-to-the-floor dance music: other tracks may
            get fewer cues.
          </p>
          {scan.running && (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Finding cues: {scan.done} of {scan.total} tracks. The playlists
              are written again when it’s done; refresh rekordbox xml then.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
