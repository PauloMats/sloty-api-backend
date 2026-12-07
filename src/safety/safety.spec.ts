import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { BlocksService } from './blocks.service';
import { ReportsService } from './reports.service';

describe('BlocksService', () => {
  const find = jest.fn();
  const service = new BlocksService({
    userBlock: { findFirst: find },
    business: { findUnique: jest.fn().mockResolvedValue({ ownerId: 'owner' }) },
  } as never);

  beforeEach(() => find.mockReset());

  it('lets two people talk when nobody blocked', async () => {
    find.mockResolvedValue(null);
    await expect(service.assertNoBlock('a', 'b')).resolves.toBeUndefined();
  });

  it('refuses when either one blocked the other', async () => {
    find.mockResolvedValue({ id: 'x' });
    await expect(service.assertNoBlock('a', 'b')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          OR: [
            { blockerId: 'a', blockedId: 'b' },
            { blockerId: 'b', blockedId: 'a' },
          ],
        },
      }),
    );
  });

  it('checks the owner of the business', async () => {
    find.mockResolvedValue({ id: 'x' });
    await expect(
      service.assertNoBlockWithBusiness('client', 'business'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});

describe('ReportsService', () => {
  const prisma = {
    business: {
      findUnique: jest.fn().mockResolvedValue({
        id: 'b1',
        ownerId: 'owner',
        name: 'João Barber',
        description: null,
      }),
    },
    report: {
      findFirst: jest.fn(),
      create: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    },
  };
  const service = new ReportsService(prisma as never, {} as never);
  const dto = {
    targetType: 'BUSINESS',
    targetId: 'b1',
    reason: 'SCAM',
  } as never;

  beforeEach(() => jest.clearAllMocks());

  it('does not accept reporting yourself', async () => {
    await expect(service.create('owner', dto)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.report.create).not.toHaveBeenCalled();
  });

  it('does not open a second report while the first is open', async () => {
    prisma.report.findFirst.mockResolvedValue({ id: 'r1', status: 'OPEN' });
    await expect(service.create('client', dto)).resolves.toEqual({
      id: 'r1',
      status: 'OPEN',
    });
    expect(prisma.report.create).not.toHaveBeenCalled();
  });

  it('keeps a copy of what was reported', async () => {
    prisma.report.findFirst.mockResolvedValue(null);
    prisma.report.create.mockResolvedValue({ id: 'r2' });
    await service.create('client', dto);
    const [call] = prisma.report.create.mock.calls[0] as [
      { data: Record<string, unknown> },
    ];
    expect(call.data).toMatchObject({
      targetUserId: 'owner',
      businessId: 'b1',
      snapshot: { name: 'João Barber', description: null },
    });
  });

  it('limits how many reports one account sends per hour', async () => {
    prisma.report.findFirst.mockResolvedValue(null);
    prisma.report.count.mockResolvedValueOnce(10);
    await expect(service.create('client', dto)).rejects.toMatchObject({
      status: 429,
    });
    expect(prisma.report.create).not.toHaveBeenCalled();
  });
});
