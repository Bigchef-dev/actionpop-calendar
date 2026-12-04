import type { Prisma } from '@prisma/client';

/** Shared persistence types kept in a leaf module so query helpers and repositories can
 * depend on them without importing each other. */
export type RegistryClient = Prisma.TransactionClient;

export interface GroupRegistryCounts {
  readonly active: number;
  readonly pending: number;
  readonly unlisted: number;
  readonly stopped: number;
  /** Listed active groups whose position could not be attached to a commune. */
  readonly unattached: number;
}
