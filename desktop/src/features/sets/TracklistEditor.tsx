// Writing, pasting or editing a saved set's own tracklist and its page link.
import { ClipboardPaste, Loader2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { type SavedSet, setsApi } from "@/features/sets/api";
import { readClipboard } from "@/features/tracklists/api";

/** Write, paste or edit a set's tracklist (saved as the user's own) and its
 *  page link. */
export function TracklistEditor({
  set,
  initial,
  note,
  onSaved,
  onCancel,
}: {
  set: SavedSet;
  /** The text to start from (the shown tracklist, when editing it). */
  initial: string;
  /** Said above the box, e.g. that an edit is saved as the user's own. */
  note?: string | null;
  onSaved: (s: SavedSet) => void;
  onCancel?: () => void;
}) {
  const [text, setText] = useState(initial);
  const [url, setUrl] = useState(set.tracklist_url ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const link = url.trim() || /https?:\/\/\S+/.exec(text)?.[0] || null;
      onSaved(await setsApi.setTracklist(set.id, text, link));
    } catch (e) {
      setError(String(e));
      setSaving(false);
    }
  }

  return (
    <div className="space-y-2">
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={
          "Type or paste the tracklist, one track per line (times are optional):\n\n0:00 Artist - Title\n4:12 Artist - Title (Remix)\n8:30 ID - ID"
        }
        className="min-h-[12rem] w-full resize-y rounded-md border border-input bg-background p-3 font-mono text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <Input
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        placeholder="Link to the tracklist page (optional; found in a 1001Tracklists paste)"
      />
      {error && <p className="text-sm text-red-300">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button
          variant="ghost"
          size="sm"
          className="mr-auto"
          onClick={async () => {
            const clip = await readClipboard();
            if (clip?.trim()) setText(clip);
          }}
        >
          <ClipboardPaste className="h-4 w-4" /> Paste from clipboard
        </Button>
        {onCancel && (
          <Button variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button size="sm" onClick={() => void save()} disabled={saving}>
          {saving && <Loader2 className="h-4 w-4 animate-spin" />} Save as
          your own
        </Button>
      </div>
    </div>
  );
}
