import { Prisma } from '@prisma/client';

import type { GroupCatalogueEntry } from '../adapters/action-populaire-schemas.js';
import type { ObservedGroup } from '../groups/observed-groups.js';
import {
  registerObservedGroups,
  type GroupRegistrationOutcome,
} from './postgres-group-discovery.js';
import { countGroupScopes, findGroupScope } from './postgres-group-queries.js';

export type RegistryClient = Prisma.TransactionClient;

export interface GroupRegistryCounts {
  readonly active: number;
  readonly pending: number;
  readonly unlisted: number;
  readonly stopped: number;
  /** Listed active groups whose position could not be attached to a commune. */
  readonly unattached: number;
}

/** Published group identity and catalogue; scheduling state is not stored here. */
export class GroupRepository {
  public constructor(private readonly client: RegistryClient) {}

  public registerObservedGroups(
    groups: readonly ObservedGroup[],
    observedAt: Date,
  ): Promise<GroupRegistrationOutcome> {
    return registerObservedGroups(this.client, groups, observedAt);
  }

  public findGroup(scopeId: string): Promise<GroupCatalogueEntry | undefined> {
    return findGroupScope(this.client, scopeId);
  }

  public counts(): Promise<GroupRegistryCounts> {
    return countGroupScopes(this.client);
  }
}
