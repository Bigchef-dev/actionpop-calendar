import type { GroupCatalogueEntry } from '../adapters/action-populaire-schemas.js';
import type { ObservedGroup } from '../groups/observed-groups.js';
import type { ScopeKind } from '../scopes/scope-kind.js';
import { GroupRepository } from './postgres-group-repository.js';
import type { GroupRegistryCounts, RegistryClient } from './postgres-group-types.js';
import type { GroupRegistrationOutcome } from './postgres-group-discovery.js';
import { ScopeScheduleRepository } from './postgres-scope-schedule-repository.js';
import type { ScopeIdLookup } from './postgres-scope-schedule-repository.js';
import type { ActiveScope } from './postgres-scope-queries.js';

export type { GroupRegistryCounts, RegistryClient } from './postgres-group-types.js';
export type { ScopeIdLookup } from './postgres-scope-schedule-repository.js';

/**
 * Backwards-compatible facade over the two focused repositories: published group
 * identity (`GroupRepository`) and scheduling state (`ScopeScheduleRepository`).
 * Existing call sites keep one dependency while neither repository owns the other's
 * columns.
 */
export class PostgresGroupRegistry {
  private readonly groups: GroupRepository;
  private readonly schedules: ScopeScheduleRepository;

  public constructor(client: RegistryClient) {
    this.groups = new GroupRepository(client);
    this.schedules = new ScopeScheduleRepository(client);
  }

  public bootstrapScope(scopeId: string, kind: ScopeKind = 'group'): Promise<void> {
    return this.schedules.bootstrapScope(scopeId, kind);
  }

  public ensureMapScope(enabled: boolean): Promise<void> {
    return this.schedules.ensureMapScope(enabled);
  }

  public setMapScopeEnabled(enabled: boolean): Promise<void> {
    return this.schedules.setMapScopeEnabled(enabled);
  }

  public isMapScopeActive(): Promise<boolean> {
    return this.schedules.isMapScopeActive();
  }

  public registerObservedGroups(
    groups: readonly ObservedGroup[],
    observedAt: Date,
  ): Promise<GroupRegistrationOutcome> {
    return this.groups.registerObservedGroups(groups, observedAt);
  }

  public resolveScopeIds(
    scopeKeys: readonly string[],
    kind: ScopeKind = 'group',
  ): Promise<ScopeIdLookup> {
    return this.schedules.resolveScopeIds(scopeKeys, kind);
  }

  public promotePendingScopes(limit: number): Promise<readonly string[]> {
    return this.schedules.promotePendingScopes(limit);
  }

  public markStoppedUnknown(scopeId: string, reason: string, stoppedAt: Date): Promise<boolean> {
    return this.schedules.markStoppedUnknown(scopeId, reason, stoppedAt);
  }

  public activeScopes(): Promise<readonly ActiveScope[]> {
    return this.schedules.activeScopes();
  }

  public findGroup(scopeId: string): Promise<GroupCatalogueEntry | undefined> {
    return this.groups.findGroup(scopeId);
  }

  public counts(): Promise<GroupRegistryCounts> {
    return this.groups.counts();
  }
}
