"use client";

import { motion } from "framer-motion";
import { useTranslations } from "next-intl";
import type { ClocktowerGameState } from "@/types/clocktower";
import type { NightPrompt } from "@/hooks/useClocktowerGameLogic";

interface ClocktowerNightOverlayProps {
  gameState: ClocktowerGameState;
  nightPrompt: NightPrompt;
  selectedSeats: number[];
  onToggleSeat: (seat: number) => void;
  onConfirmTargets: () => void;
  onAckInfo: () => void;
}

export function ClocktowerNightOverlay({
  gameState,
  nightPrompt,
  selectedSeats,
  onToggleSeat,
  onConfirmTargets,
  onAckInfo,
}: ClocktowerNightOverlayProps) {
  const t = useTranslations();

  const pickHints: Record<string, string> = {
    poisoner: t("clocktower.night.poisonerPick"),
    monk: t("clocktower.night.monkPick"),
    imp: t("clocktower.night.impPick"),
    fortuneTeller: t("clocktower.night.fortunePick", { picked: selectedSeats.length }),
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
      <motion.div
        initial={{ opacity: 0, scale: 0.94, y: 10 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.3, ease: "easeOut" }}
        className="wc-panel wc-panel--strong wc-panel--decorated w-full max-w-lg p-8"
      >
        <p className="mb-4 text-center text-sm uppercase tracking-widest text-[var(--text-secondary)]">
          {t("clocktower.night.yourTurn")}
        </p>

        {nightPrompt.mode === "showInfo" ? (
          <>
            <p className="mb-2 text-center font-serif text-lg font-bold text-[var(--color-gold)]">
              {t("clocktower.night.infoTitle")}
            </p>
            <p className="mb-8 whitespace-pre-wrap text-center leading-relaxed text-[var(--text-primary)]">
              {nightPrompt.infoText}
            </p>
            <button
              onClick={onAckInfo}
              className="wc-action-btn wc-action-btn--primary mx-auto"
            >
              {t("clocktower.night.gotIt")}
            </button>
          </>
        ) : (
          <>
            <p className="mb-6 text-center text-sm text-[var(--color-gold)]">
              {pickHints[nightPrompt.actionKind ?? "poisoner"]}
            </p>
            <div className="mb-8 grid grid-cols-4 gap-2">
              {gameState.players.map((p) => {
                const valid = nightPrompt.validSeats?.includes(p.seat) ?? false;
                const selected = selectedSeats.includes(p.seat);
                return (
                  <button
                    key={p.playerId}
                    disabled={!valid}
                    onClick={() => onToggleSeat(p.seat)}
                    className={[
                      "rounded-md border-2 p-2 text-xs transition-all",
                      selected
                        ? "border-[var(--color-gold)] bg-[var(--color-gold)]/20 text-[var(--color-gold)]"
                        : valid
                          ? "border-[var(--border-color)] bg-[var(--bg-card)] text-[var(--text-primary)] hover:border-[var(--color-gold)]/60"
                          : "border-[var(--border-color)]/40 bg-transparent text-[var(--text-secondary)]/40 cursor-not-allowed",
                    ].join(" ")}
                  >
                    <span className="block font-bold">{p.seat + 1}</span>
                    <span className="block max-w-full truncate">{p.displayName}</span>
                  </button>
                );
              })}
            </div>
            <button
              onClick={onConfirmTargets}
              disabled={selectedSeats.length !== (nightPrompt.targetsNeeded ?? 1)}
              className="wc-action-btn wc-action-btn--primary mx-auto disabled:cursor-not-allowed disabled:opacity-40"
            >
              {t("clocktower.night.confirm")}
            </button>
          </>
        )}
      </motion.div>
    </div>
  );
}
