import { FolderOpen } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Empty state for a view whose folder hasn't been chosen yet, with a way to fix it. */
export function FolderNotSet({
  folder,
  onOpenSettings,
}: {
  folder: "library" | "staging";
  onOpenSettings: () => void;
}) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 text-center text-muted-foreground">
      <FolderOpen className="h-8 w-8" />
      <div>No {folder} folder chosen yet.</div>
      <Button size="sm" onClick={onOpenSettings}>
        Choose a folder in Settings
      </Button>
    </div>
  );
}
