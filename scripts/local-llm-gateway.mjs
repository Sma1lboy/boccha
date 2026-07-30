#!/usr/bin/env node
/**
 * 本地 LLM 网关:OpenAI 兼容 /v1/chat/completions → 本地 Claude Code CLI(或 Codex CLI)
 * 让 wolfcha 走本地订阅,不花 API 钱。
 *
 * 用法:
 *   node scripts/local-llm-gateway.mjs                 # 默认 claude,模型 haiku,端口 8788
 *   GATEWAY_BACKEND=codex node scripts/local-llm-gateway.mjs
 *   GATEWAY_MODEL=sonnet GATEWAY_PORT=8788 node scripts/local-llm-gateway.mjs
 *
 * .env.local 配套:
 *   TOKENDANCE_BASE_URL=http://127.0.0.1:8788/v1
 *   TOKENDANCE_API_KEY=local
 *   NEXT_PUBLIC_GENERATOR_MODEL=deepseek-v4-pro   # 角色生成也走 tokendance→本网关
 */

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

const PORT = Number(process.env.GATEWAY_PORT || 8788);
const BACKEND = process.env.GATEWAY_BACKEND || "claude"; // claude | codex
const MODEL = process.env.GATEWAY_MODEL || (BACKEND === "claude" ? "haiku" : "");
const MAX_CONCURRENCY = Number(process.env.GATEWAY_CONCURRENCY || 6);
const SPAWN_TIMEOUT_MS = Number(process.env.GATEWAY_TIMEOUT_MS || 300000);

// ponytail: 简单信号量限并发,CLI 进程重,超了排队
let running = 0;
const queue = [];
const acquire = () =>
  new Promise((res) => {
    if (running < MAX_CONCURRENCY) {
      running++;
      res();
    } else queue.push(res);
  });
const release = () => {
  running--;
  const next = queue.shift();
  if (next) {
    running++;
    next();
  }
};

/** 把 OpenAI messages 摊平成 system 文本 + 对话文本 */
function flattenMessages(messages) {
  const textOf = (content) => {
    if (typeof content === "string") return content;
    if (Array.isArray(content))
      return content
        .map((p) => (p && typeof p === "object" && "text" in p ? p.text : ""))
        .join("\n");
    return "";
  };
  let system = "";
  const parts = [];
  for (const m of messages || []) {
    const text = textOf(m.content);
    if (!text) continue;
    if (m.role === "system") system += (system ? "\n\n" : "") + text;
    else if (m.role === "assistant") parts.push(`[你上一轮的输出]\n${text}`);
    else parts.push(text);
  }
  return { system, prompt: parts.join("\n\n") };
}

function runWithTimeout(child, ms) {
  const timer = setTimeout(() => {
    try {
      child.kill("SIGKILL");
    } catch {}
  }, ms);
  child.on("exit", () => clearTimeout(timer));
}

/** claude -p 非流式:--output-format json → {result} */
function claudeOnce(system, prompt) {
  return new Promise((resolve, reject) => {
    const args = ["-p", "--model", MODEL, "--output-format", "json", "--disable-slash-commands"];
    if (system) args.push("--system-prompt", system);
    const child = spawn("claude", args, {
      cwd: tmpdir(),
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, CLAUDE_CODE_SIMPLE: "1" }, // 跳过 hooks/CLAUDE.md,纯净角色扮演
    });
    runWithTimeout(child, SPAWN_TIMEOUT_MS);
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(`claude exit ${code}: ${err.slice(0, 500)}`));
      try {
        const parsed = JSON.parse(out);
        resolve(String(parsed.result ?? ""));
      } catch {
        resolve(out.trim());
      }
    });
    child.stdin.end(prompt);
  });
}

/** claude -p 流式:stream-json + partial messages → 逐 text_delta 回调 */
function claudeStream(system, prompt, onDelta) {
  return new Promise((resolve, reject) => {
    const args = [
      "-p",
      "--model",
      MODEL,
      "--output-format",
      "stream-json",
      "--include-partial-messages",
      "--verbose",
      "--disable-slash-commands",
    ];
    if (system) args.push("--system-prompt", system);
    const child = spawn("claude", args, {
      cwd: tmpdir(),
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, CLAUDE_CODE_SIMPLE: "1" },
    });
    runWithTimeout(child, SPAWN_TIMEOUT_MS);
    let buf = "";
    let emitted = false;
    let finalResult = "";
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    child.stdout.on("data", (d) => {
      buf += d;
      const lines = buf.split("\n");
      buf = lines.pop() || "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const json = JSON.parse(trimmed);
          const delta = json?.event?.delta;
          if (delta?.type === "text_delta" && typeof delta.text === "string") {
            emitted = true;
            onDelta(delta.text);
          } else if (json?.type === "result" && typeof json.result === "string") {
            finalResult = json.result;
          }
        } catch {
          // 非 JSON 行忽略
        }
      }
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0 && !emitted) {
        return reject(new Error(`claude exit ${code}: ${err.slice(0, 500)}`));
      }
      // 没拿到增量但有最终结果 → 一次性吐出
      if (!emitted && finalResult) onDelta(finalResult);
      resolve();
    });
    child.stdin.end(prompt);
  });
}

/** codex exec:无增量,拿最终消息 */
function codexOnce(system, prompt) {
  return new Promise((resolve, reject) => {
    const dir = mkdtempSync(join(tmpdir(), "codex-gw-"));
    const outFile = join(dir, "last.txt");
    const args = ["exec", "--skip-git-repo-check", "--output-last-message", outFile];
    if (MODEL) args.push("-m", MODEL);
    const child = spawn("codex", args, { cwd: dir, stdio: ["pipe", "ignore", "pipe"] });
    runWithTimeout(child, SPAWN_TIMEOUT_MS);
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", (code) => {
      try {
        const text = readFileSync(outFile, "utf8").trim();
        rmSync(dir, { recursive: true, force: true });
        if (!text && code !== 0) return reject(new Error(`codex exit ${code}: ${err.slice(0, 500)}`));
        resolve(text);
      } catch (e) {
        rmSync(dir, { recursive: true, force: true });
        reject(code !== 0 ? new Error(`codex exit ${code}: ${err.slice(0, 500)}`) : e);
      }
    });
    const full = system ? `${system}\n\n---\n\n${prompt}` : prompt;
    child.stdin.end(full);
  });
}

const chunkPayload = (id, content, finish = null) =>
  JSON.stringify({
    id,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model: MODEL || BACKEND,
    choices: [{ index: 0, delta: content === null ? {} : { content }, finish_reason: finish }],
  });

const server = createServer(async (req, res) => {
  if (req.method !== "POST" || !req.url?.includes("/chat/completions")) {
    res.writeHead(404).end("not found");
    return;
  }
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", async () => {
    let payload;
    try {
      payload = JSON.parse(body);
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "invalid json" }));
      return;
    }
    const { messages, stream } = payload;
    const { system, prompt } = flattenMessages(messages);
    // response_format json_object → 提示词兜底强调(claude 无原生 json mode)
    const wantsJson = payload?.response_format?.type === "json_object";
    const finalPrompt = wantsJson
      ? `${prompt}\n\n(严格只输出 JSON,不要 markdown 代码块,不要解释)`
      : prompt;
    const id = `gw-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    await acquire();
    const started = Date.now();
    try {
      if (stream) {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        });
        const onDelta = (text) => res.write(`data: ${chunkPayload(id, text)}\n\n`);
        if (BACKEND === "claude") {
          await claudeStream(system, finalPrompt, onDelta);
        } else {
          const text = await codexOnce(system, finalPrompt);
          onDelta(text);
        }
        res.write(`data: ${chunkPayload(id, null, "stop")}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
      } else {
        const text =
          BACKEND === "claude"
            ? await claudeOnce(system, finalPrompt)
            : await codexOnce(system, finalPrompt);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            id,
            object: "chat.completion",
            created: Math.floor(Date.now() / 1000),
            model: MODEL || BACKEND,
            choices: [
              { index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" },
            ],
            usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
          })
        );
      }
      console.log(
        `[gateway] ${stream ? "stream" : "once"} ok in ${Date.now() - started}ms (running=${running})`
      );
    } catch (e) {
      console.error("[gateway] error:", e.message);
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: String(e.message) } }));
      } else {
        res.end();
      }
    } finally {
      release();
    }
  });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(
    `[gateway] listening on http://127.0.0.1:${PORT}/v1/chat/completions  backend=${BACKEND} model=${MODEL || "(default)"} concurrency=${MAX_CONCURRENCY}`
  );
});
