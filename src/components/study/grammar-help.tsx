"use client";

import { useState } from "react";

interface Props {
  front: string;
  back: string;
  sourceLanguage: string;
  targetLanguage: string;
}

export default function GrammarHelp({
  front,
  back,
  sourceLanguage,
  targetLanguage,
}: Props) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [explanation, setExplanation] = useState("");
  const [question, setQuestion] = useState("");

  async function ask(customQuestion = "") {
    setOpen(true);
    setLoading(true);
    try {
      const res = await fetch("/api/grammar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          front,
          back,
          question: customQuestion,
          sourceLanguage,
          targetLanguage,
        }),
      });
      const data = await res.json();
      setExplanation(data.explanation || "Could not get an explanation.");
    } catch {
      setExplanation("Error getting an explanation. Check your API key.");
    }
    setLoading(false);
  }

  function askFollowUp() {
    if (!question.trim()) return;
    ask(question);
    setQuestion("");
  }

  if (!open) {
    return (
      <button
        onClick={() => ask()}
        className="text-sm text-blue-600 hover:underline"
      >
        Explain the grammar
      </button>
    );
  }

  return (
    <div className="bg-blue-50 border border-blue-100 rounded-xl p-4 text-left">
      {loading ? (
        <p className="text-sm text-blue-600">Thinking...</p>
      ) : (
        <div className="text-sm text-blue-900 whitespace-pre-wrap">
          {explanation}
        </div>
      )}
      <div className="mt-3 flex gap-2">
        <input
          type="text"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") askFollowUp();
          }}
          placeholder="Ask a follow-up..."
          className="flex-1 px-3 py-1.5 border border-blue-200 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-400"
        />
        <button
          onClick={askFollowUp}
          className="px-3 py-1.5 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700 transition"
        >
          Ask
        </button>
      </div>
    </div>
  );
}
