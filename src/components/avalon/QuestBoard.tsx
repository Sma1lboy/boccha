"use client";

import { useTranslations } from "next-intl";
import { QUEST_SIZES, questFailsRequired, type AvalonGameState } from "@/types/avalon";

interface QuestBoardProps {
  gameState: AvalonGameState;
}

export function QuestBoard({ gameState }: QuestBoardProps) {
  const t = useTranslations();
  const sizes = QUEST_SIZES[gameState.playerCount] ?? [];

  return (
    <div className="flex items-center gap-4">
      <div className="flex gap-2">
        {sizes.map((size, i) => {
          const result = gameState.questResults[i];
          const isCurrent = i === gameState.questIndex && gameState.winner === null;
          const twoFails = questFailsRequired(gameState.playerCount, i) === 2;
          return (
            <div
              key={i}
              title={twoFails ? t("avalon.board.twoFailsNote") : undefined}
              className={[
                "flex h-12 w-12 flex-col items-center justify-center rounded-full border-2 text-xs font-bold transition-all font-serif",
                result === true
                  ? "border-[var(--color-success)] bg-[var(--color-success)]/20 text-[var(--color-success)] shadow-[0_0_10px_rgba(5,150,105,0.25)]"
                  : result === false
                    ? "border-[var(--color-blood)] bg-[var(--color-blood)]/20 text-[var(--color-blood-light)] shadow-[0_0_10px_rgba(138,28,28,0.3)]"
                    : isCurrent
                      ? "border-[var(--color-gold)] bg-[var(--color-gold)]/10 text-[var(--color-gold)] animate-[wc-pulse-border_2s_infinite]"
                      : "border-[var(--border-color)] bg-[var(--bg-card)]/60 text-[var(--text-secondary)]",
              ].join(" ")}
            >
              <span className="text-sm leading-none">{size}</span>
              {twoFails && <span className="text-[9px] leading-none opacity-80">×2</span>}
            </div>
          );
        })}
      </div>
      <div className="flex flex-col items-center gap-1">
        <span className="text-[10px] uppercase tracking-wide text-[var(--text-secondary)]">
          {t("avalon.board.rejectTracker")}
        </span>
        <div className="flex gap-1">
          {Array.from({ length: 5 }, (_, i) => (
            <span
              key={i}
              className={[
                "h-2.5 w-2.5 rounded-full border transition-colors",
                i < gameState.rejectCount
                  ? "border-[var(--color-blood)] bg-[var(--color-blood)]"
                  : "border-[var(--border-color)] bg-transparent",
              ].join(" ")}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
