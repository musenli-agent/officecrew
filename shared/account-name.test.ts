import { describe, expect, it } from 'vitest';
import { defaultClaudeAccountName } from './account-name';

describe('defaultClaudeAccountName', () => {
  it('um único conta usa o nome do produto', () => {
    expect(defaultClaudeAccountName('A', 1)).toBe('Claude Code');
    expect(defaultClaudeAccountName('C', 1)).toBe('Claude Code');
    expect(defaultClaudeAccountName('', 2)).toBe('Claude Code');
  });

  it('várias contas levam a letra no nome, como o Codex', () => {
    expect(defaultClaudeAccountName('C', 2)).toBe('Claude Code C');
    expect(defaultClaudeAccountName('D', 3)).toBe('Claude Code D');
  });
});
