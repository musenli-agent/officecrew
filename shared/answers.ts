// 通过办公室回答 AskUserQuestion 的提问（POST /api/permissions/:id/decision 的 `answer` 决策）：
// 与请求中的问题做校验，以及生成时间线摘要。纯代码，供服务器
// （server/permissions/registry.ts）、demo 模拟器和页面（回答卡片）使用。
import { maskSecrets, truncate } from './activity';
import type { AskQuestion, PermissionAnswer } from './types';
import { tr } from './i18n';

/** 回答中可接受的自由文本（"Outro"）最大长度。 */
export const ANSWER_OTHER_MAX = 2_000;
/** 向用户提问所用的工具。 */
export const ASK_TOOL = 'AskUserQuestion';

const SUMMARY_MAX = 300;

/**
 * 把回答与请求中的问题核对，并返回规范化后的结果（按问题的顺序、选项按升序、
 * 自由文本去除首尾空白、不含空字段）。undefined = 不合格：问题没有回答或
 * 回答两次、请求中不存在的问题或选项、非 multiSelect 却不止一个选项或同时带自由文本、
 * multiSelect 却没有任何选择。
 */
export function checkAnswers(questions: readonly AskQuestion[], answers: readonly PermissionAnswer[] | undefined): PermissionAnswer[] | undefined {
  if (!questions.length || !Array.isArray(answers) || answers.length !== questions.length) return undefined;
  const byQuestion = new Map<number, PermissionAnswer>();
  for (const a of answers) {
    if (!a || typeof a !== 'object' || byQuestion.has(a.question)) return undefined;
    byQuestion.set(a.question, a);
  }
  const out: PermissionAnswer[] = [];
  for (const q of questions) {
    const a = byQuestion.get(q.index);
    if (!a) return undefined;
    const raw = Array.isArray(a.options) ? a.options : [];
    const options = [...new Set(raw)].sort((x, y) => x - y);
    if (options.length !== raw.length || options.some((i) => !q.options.some((o) => o.index === i))) return undefined;
    const other = typeof a.other === 'string' ? a.other.trim() : '';
    if (other.length > ANSWER_OTHER_MAX) return undefined;
    const picks = options.length + (other ? 1 : 0);
    if (q.multiSelect ? picks < 1 : picks !== 1) return undefined;
    out.push({ question: q.index, ...(options.length ? { options } : {}), ...(other ? { other } : {}) });
  }
  return out;
}

/**
 * 用于时间线的简短选择摘要，问题文本已脱敏（自由文本在这里脱敏）：
 * 葡语示例："Banco: Redis · Testes: Unidade, E2E"（数据库：Redis · 测试：单元、E2E）。
 */
export function answerSummary(questions: readonly AskQuestion[], answers: readonly PermissionAnswer[]): string {
  const parts = answers.flatMap((a) => {
    const q = questions.find((x) => x.index === a.question);
    if (!q) return [];
    const labels = (a.options ?? []).map((i) => q.options.find((o) => o.index === i)?.label ?? tr('opção {0}', [i + 1]));
    if (a.other) labels.push(`“${truncate(maskSecrets(a.other.slice(0, ANSWER_OTHER_MAX)), 80)}”`);
    return [`${q.header ?? truncate(q.question, 40)}: ${labels.join(', ')}`];
  });
  return truncate(parts.join(' · '), SUMMARY_MAX);
}
