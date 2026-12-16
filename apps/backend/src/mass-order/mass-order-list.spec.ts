import { UserRole } from '@prisma/client';
import { MassOrderService } from './mass-order.service';

jest.mock('../common/user.utils', () => ({
  resolveParishForUser: jest.fn(async () => ({ parishId: 'p1' })),
}));

/** The parish's Mass Requests list: which orders each tab asks for, and
 * in which order. */
describe('MassOrderService.findAllUnprocessMass', () => {
  const findMany = jest.fn(async () => []);
  const count = jest.fn(async () => 0);
  const service = new MassOrderService(
    { massOrder: { findMany, count } } as never,
    {} as never
  );
  const parishUser = { id: 'u1', role: UserRole.PARISH };

  beforeEach(() => {
    findMany.mockClear();
    count.mockClear();
  });

  type DateBounds = { gte?: Date; lt?: Date; lte?: Date };
  type ListQuery = {
    where: {
      mass: { parishId: string; AND: { startAt: DateBounds }[] };
      payments: unknown;
      createdAt?: unknown;
    };
    orderBy: unknown;
  };
  const lastQuery = () => (findMany.mock.calls[0] as unknown as [ListQuery])[0];

  it('upcoming (default): masses not started yet, soonest mass first', async () => {
    await service.findAllUnprocessMass({}, parishUser);
    const { where, orderBy } = lastQuery();
    expect(where.mass.parishId).toBe('p1');
    expect(where.mass.AND[0].startAt.gte).toBeInstanceOf(Date);
    expect(where.payments).toEqual({ some: { status: 'COMPLETED' } });
    expect(orderBy).toEqual([{ mass: { startAt: 'asc' } }, { createdAt: 'asc' }]);
  });

  it('past: masses already started, most recent mass first', async () => {
    await service.findAllUnprocessMass({ period: 'past' }, parishUser);
    const { where, orderBy } = lastQuery();
    expect(where.mass.AND[0].startAt.lt).toBeInstanceOf(Date);
    expect(orderBy).toEqual([{ mass: { startAt: 'desc' } }, { createdAt: 'asc' }]);
  });

  it('filters the date range on the mass date, not the order date', async () => {
    const from = '2026-12-01T00:00:00.000Z';
    const to = '2026-12-10T23:59:59.999Z';
    await service.findAllUnprocessMass({ period: 'past', from, to }, parishUser);
    const { where } = lastQuery();
    expect(where.mass.AND[1]).toEqual({ startAt: { gte: new Date(from), lte: new Date(to) } });
    expect(where.createdAt).toBeUndefined();
  });
});
