import { describe, expect, it } from 'vitest';
import { collectKeys } from '../../scripts/i18n-check';
import { PT_BR } from '../../shared/locales/pt-BR';

describe('cobertura do português', () => {
  it('cobre todos os textos usados e não tem chaves obsoletas', () => {
    expect(Object.keys(PT_BR).sort()).toEqual([...collectKeys().keys()].sort());
  });
});
