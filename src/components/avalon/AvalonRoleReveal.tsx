"use client";

import { motion } from "framer-motion";
import { useTranslations } from "next-intl";
import type { AvalonPlayer } from "@/types/avalon";
import { getPrivateKnowledge } from "@/game/avalon/rules";

interface AvalonRoleRevealProps {
  players: AvalonPlayer[];
  humanPlayer: AvalonPlayer;
  onConfirm: () => void;
}

export function AvalonRoleReveal({ players, humanPlayer, onConfirm }: AvalonRoleRevealProps) {
  const t = useTranslations();
  const knowledge = getPrivateKnowledge(players, humanPlayer);
  const sep = t("common.listSeparator");
  const label = (seat: number) => {
    const p = players.find((pl) => pl.seat === seat);
    return t("mentions.playerLabel", { seat: seat + 1, name: p?.displayName ?? "?" });
  };

  const knowledgeLines: string[] = [];
  if (knowledge.evilSeats) {
    knowledgeLines.push(
      t("avalon.roleReveal.evilSeats", { seats: knowledge.evilSeats.map(label).join(sep) })
    );
  }
  if (knowledge.merlinCandidateSeats) {
    knowledgeLines.push(
      t("avalon.roleReveal.merlinCandidates", {
        seats: knowledge.merlinCandidateSeats.map(label).join(sep),
      })
    );
  }
  if (knowledge.evilTeammateSeats) {
    knowledgeLines.push(
      t("avalon.roleReveal.evilTeammates", {
        seats: knowledge.evilTeammateSeats.map(label).join(sep),
      })
    );
  }
  if (knowledgeLines.length === 0) {
    knowledgeLines.push(t("avalon.roleReveal.knowNothing"));
  }

  const isEvil = humanPlayer.alignment === "evil";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
      <motion.div
        initial={{ opacity: 0, scale: 0.92, y: 12 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.4, ease: [0.34, 1.56, 0.64, 1] }}
        className="wc-panel wc-panel--strong wc-panel--decorated w-full max-w-md p-8 text-center"
      >
        <p className="mb-2 text-sm uppercase tracking-widest text-[var(--text-secondary)]">
          {t("avalon.roleReveal.youAre")}
        </p>
        <h2
          className={`mb-1 font-serif text-3xl font-bold ${
            isEvil ? "text-[var(--color-blood-light)]" : "text-[var(--color-gold)]"
          }`}
        >
          {t(`avalon.roles.${humanPlayer.role}` as never)}
        </h2>
        <p
          className={`mb-4 text-sm ${
            isEvil ? "text-[var(--color-blood-light)]/70" : "text-[var(--color-gold)]/70"
          }`}
        >
          {t(`avalon.alignment.${humanPlayer.alignment}` as never)}
        </p>
        <p className="mb-6 text-sm leading-relaxed text-[var(--text-primary)]">
          {t(`avalon.roleDesc.${humanPlayer.role}` as never)}
        </p>
        <div className="mb-8 space-y-2 rounded-md border border-[var(--border-color)] bg-[var(--bg-card)]/70 p-4 text-left">
          {knowledgeLines.map((line, i) => (
            <p key={i} className="text-sm text-[var(--color-gold)]">
              {line}
            </p>
          ))}
        </div>
        <button onClick={onConfirm} className="wc-action-btn wc-action-btn--primary mx-auto">
          {t("avalon.roleReveal.gotIt")}
        </button>
      </motion.div>
    </div>
  );
}
