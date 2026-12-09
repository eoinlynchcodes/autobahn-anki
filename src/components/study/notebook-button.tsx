"use client";

import { useState } from "react";

export default function NotebookButton({ onSave }: { onSave: () => Promise<boolean> }) {
  const [state, setState] = useState<"idle" | "saving" | "saved" | "failed">("idle");

  async function save() {
    setState("saving");
    setState((await onSave()) ? "saved" : "failed");
  }

  return (
    <button
      onClick={save}
      disabled={state === "saving" || state === "saved"}
      className="text-sm text-blue-600 hover:underline disabled:text-gray-400 disabled:no-underline"
    >
      {state === "saved"
        ? "Saved to notebook"
        : state === "saving"
          ? "Saving..."
          : state === "failed"
            ? "Couldn't save. Try again"
            : "Save to notebook"}
    </button>
  );
}
