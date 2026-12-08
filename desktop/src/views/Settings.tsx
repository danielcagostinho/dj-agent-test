import { ArrowRight, FolderOpen } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";

function PathRow({
  label,
  hint,
  value,
  placeholder,
  onPick,
}: {
  label: string;
  hint: string;
  value: string | null;
  placeholder: string;
  onPick: () => void;
}) {
  return (
    <div>
      <label className="block text-xs text-muted-foreground">{label}</label>
      <p className="mb-1.5 mt-0.5 text-xs text-muted-foreground/70">{hint}</p>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1 truncate rounded-md border border-input bg-background px-3 py-2 text-sm text-muted-foreground">
          {value || placeholder}
        </div>
        <Button variant="outline" onClick={onPick}>
          <FolderOpen className="h-4 w-4" /> Choose…
        </Button>
      </div>
    </div>
  );
}

export function SettingsView({ onDone }: { onDone?: () => void }) {
  const [library, setLibrary] = useState<string | null>(null);
  const [staging, setStaging] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    api
      .settings()
      .then((s) => {
        setLibrary(s.library_path);
        setStaging(s.staging_path);
      })
      .catch(() => {});
  }, []);

  async function save() {
    setErr(null);
    try {
      await api.saveFolders({
        library_path: library ?? undefined,
        staging_path: staging ?? undefined,
      });
      onDone?.();
    } catch (e) {
      setErr(`Couldn’t save — check the folders exist. (${e})`);
    }
  }

  // Leaves the field untouched if the dialog is cancelled.
  async function choose(set: (p: string) => void) {
    const p = await api.pickFolder();
    if (p) set(p);
  }

  return (
    <div className="mx-auto flex h-full max-w-2xl flex-col px-8 py-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold tracking-tight">Setup</h1>
        <p className="text-sm text-muted-foreground">Choose your folders to get started.</p>
      </header>

      <div className="min-h-0 flex-1 overflow-auto">
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Where your music lives, and where new downloads land.
          </p>
          <PathRow
            label="Library folder"
            hint="Your music collection — the tracks you play from."
            value={library}
            placeholder="Not set"
            onPick={() => void choose(setLibrary)}
          />
          <PathRow
            label="Staging folder"
            hint="The folder you download new music to, before it goes into your library."
            value={staging}
            placeholder="Not set"
            onPick={() => void choose(setStaging)}
          />
        </div>
        {err && <p className="mt-4 text-sm text-red-300">{err}</p>}
      </div>

      <div className="mt-6 flex items-center justify-end border-t border-border pt-4">
        <Button onClick={() => void save()} disabled={!library}>
          Save <ArrowRight className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}
