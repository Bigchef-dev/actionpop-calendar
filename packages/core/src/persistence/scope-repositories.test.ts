import { describe, expect, it, vi } from 'vitest';

import { PostgresGroupRegistry } from './postgres-group-registry.js';
import { GroupRepository } from './postgres-group-repository.js';
import { ScopeScheduleRepository } from './postgres-scope-schedule-repository.js';

describe('split scope repositories', () => {
  it('routes group identity and scheduling calls to their own repository', async () => {
    const registry = new PostgresGroupRegistry({} as never);
    const findGroup = vi.spyOn(GroupRepository.prototype, 'findGroup').mockResolvedValue(undefined);
    const promote = vi
      .spyOn(ScopeScheduleRepository.prototype, 'promotePendingScopes')
      .mockResolvedValue(['group-1']);
    const resolve = vi
      .spyOn(ScopeScheduleRepository.prototype, 'resolveScopeIds')
      .mockResolvedValue(new Map([['group-1', 'Group-1']]));

    expect(await registry.findGroup('group-1')).toBeUndefined();
    expect(await registry.promotePendingScopes(5)).toEqual(['group-1']);
    expect((await registry.resolveScopeIds(['group-1'], 'group')).get('group-1')).toBe('Group-1');

    expect(findGroup).toHaveBeenCalledWith('group-1');
    expect(promote).toHaveBeenCalledWith(5);
    expect(resolve).toHaveBeenCalledWith(['group-1'], 'group');
  });
});
