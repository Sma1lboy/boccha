"use client";

import { motion } from "framer-motion";
import { useTranslations } from "next-intl";
import type { ClocktowerPlayer } from "@/types/clocktower";
import { evilKnowledge } from "@/game/clocktower/rules";
import type { ClocktowerGameState } from "@/types/clocktower";

interface ClocktowerRoleRevealProps {
  gameState: ClocktowerGameState;
  humanPlayer: ClocktowerPlayer;
  onConfirm: () => void;
}

export function ClocktowerRoleReveal({
  gameState,
  humanPlayer,
  onConfirm,
}: ClocktowerRoleRevealProps) {
  const t = useTranslations();
  const sep = t("common.listSeparator");
  const label = (seat: number) => {
    const p = gameState.players.find((pl) => pl.seat === seat);
    return t("mentions.playerLabel", { seat: seat + 1, name: p?.displayName ?? "?" });
  };

  // 一律展示 seenRole:酒鬼看到的是镇民身份,零破绽
  const shownRole = humanPlayer.seenRole;
  // 酒鬼在自己眼里是好人镇民 → 展示阵营也按 seenRole 口径(good)
  const isEvil = humanPlayer.alignment === "evil";

  const knowledgeLines: string[] = [];
  const knowledge = evilKnowledge(gameState, humanPlayer);
  if (knowledge && knowledge.teammateSeats.length > 0) {
    knowledgeLines.push(
      t("prompts.clocktower.evilTeamInfo", {
        teammates: knowledge.teammateSeats.map(label).join(sep),
      })
    );
  }
  if (knowledge?.bluffs && knowledge.bluffs.length > 0) {
    knowledgeLines.push(
      t("prompts.clocktower.demonBluffHint", {
        bluffs: knowledge.bluffs.map((b) => t(`clocktower.roles.${b}` as never)).join(sep),
      })
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
      <motion.div
        initial={{ opacity: 0, scale: 0.92, y: 12 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.4, ease: [0.34, 1.56, 0.64, 1] }}
        className="wc-panel wc-panel--strong wc-panel--decorated w-full max-w-md p-8 text-center"
      >
        <p className="mb-2 text-sm uppercase tracking-widest text-[var(--text-secondary)]">
          {t("clocktower.roleReveal.youAre")}
        </p>
        <h2
          className={`mb-1 font-serif text-3xl font-bold ${
            isEvil ? "text-[var(--color-blood-light)]" : "text-[var(--color-gold)]"
          }`}
        >
          {t(`clocktower.roles.${shownRole}` as never)}
        </h2>
        <p
          className={`mb-4 text-sm ${
            isEvil ? "text-[var(--color-blood-light)]/70" : "text-[var(--color-gold)]/70"
          }`}
        >
          {t(`clocktower.alignment.${isEvil ? "evil" : "good"}` as never)}
        </p>
        <p className="mb-6 text-sm leading-relaxed text-[var(--text-primary)]">
          {t(`clocktower.roleDesc.${shownRole}` as never)}
        </p>
        {knowledgeLines.length > 0 && (
          <div className="mb-8 space-y-2 rounded-md border border-[var(--border-color)] bg-[var(--bg-card)]/70 p-4 text-left">
            {knowledgeLines.map((line, i) => (
              <p key={i} className="text-sm text-[var(--color-gold)]">
                {line}
              </p>
            ))}
          </div>
        )}
        <button onClick={onConfirm} className="wc-action-btn wc-action-btn--primary mx-auto">
          {t("clocktower.roleReveal.gotIt")}
        </button>
      </motion.div>
    </div>
  );
}
