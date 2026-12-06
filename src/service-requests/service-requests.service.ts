import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  Prisma,
  ServiceProposalStatus,
  ServiceRequestStatus,
} from '@prisma/client';
import { BusinessesService } from '../businesses/businesses.service';
import { BlocksService } from '../safety/blocks.service';
import { PlansService } from '../plans/plans.service';
import { RecordPaymentDto } from '../common/dto/payment.dto';
import {
  hidePayment,
  NO_PAYMENT,
  paymentData,
} from '../common/utils/payment.util';
import { AuthenticatedUser } from '../common/types/authenticated-user.type';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateServiceProposalDto,
  CreateServiceRequestDto,
  ListServiceRequestsQueryDto,
} from './dto/service-request.dto';

const REQUEST_INCLUDE = {
  category: true,
  address: true,
  client: {
    select: {
      id: true,
      name: true,
      phone: true,
    },
  },
  targetBusiness: {
    select: { id: true, name: true, ownerId: true },
  },
  proposals: {
    include: {
      business: {
        select: {
          id: true,
          ownerId: true,
          name: true,
          category: true,
          city: true,
          phone: true,
        },
      },
    },
    orderBy: { createdAt: 'desc' as const },
  },
};

const OPEN_STATUSES: ServiceRequestStatus[] = [
  ServiceRequestStatus.OPEN,
  ServiceRequestStatus.IN_NEGOTIATION,
];

type FullRequest = Prisma.ServiceRequestGetPayload<{
  include: typeof REQUEST_INCLUDE;
}>;

/**
 * O que um profissional pode ver: só a própria proposta e, enquanto o cliente
 * não aceitar a dele, nada de endereço ou telefone.
 */
function viewForProvider(request: FullRequest, businessId: string) {
  const own = request.proposals.filter(
    (item) => item.businessId === businessId,
  );
  const accepted = own.some(
    (item) => item.status === ServiceProposalStatus.ACCEPTED,
  );

  return {
    ...(accepted ? request : hidePayment(request)),
    proposals: own,
    client: {
      id: request.client.id,
      name: accepted ? request.client.name : request.client.name.split(' ')[0],
      phone: accepted ? request.client.phone : null,
    },
    address: accepted ? request.address : null,
    addressLine: accepted ? request.addressLine : null,
    latitude: accepted ? request.latitude : null,
    longitude: accepted ? request.longitude : null,
  };
}

const PUBLIC_REQUEST_SELECT = {
  id: true,
  categoryId: true,
  title: true,
  description: true,
  city: true,
  state: true,
  budgetMinCents: true,
  budgetMaxCents: true,
  currency: true,
  status: true,
  expiresAt: true,
  createdAt: true,
  updatedAt: true,
  category: {
    select: {
      id: true,
      name: true,
      slug: true,
      icon: true,
    },
  },
  proposals: {
    select: {
      id: true,
      businessId: true,
      status: true,
      createdAt: true,
    },
  },
};

@Injectable()
export class ServiceRequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly businessesService: BusinessesService,
    private readonly plans: PlansService,
    private readonly eventEmitter: EventEmitter2,
    private readonly blocks: BlocksService,
  ) {}

  async create(user: AuthenticatedUser, dto: CreateServiceRequestDto) {
    if (dto.addressId) {
      const address = await this.prisma.userAddress.findFirst({
        where: {
          id: dto.addressId,
          userId: user.sub,
        },
        select: { id: true },
      });

      if (!address) {
        throw new BadRequestException({
          code: 'SERVICE_REQUEST_ADDRESS_INVALID',
          message: 'Address does not belong to the current user.',
        });
      }
    }

    if (dto.targetBusinessId) {
      await this.blocks.assertNoBlockWithBusiness(
        user.sub,
        dto.targetBusinessId,
      );
    }

    return this.prisma.serviceRequest.create({
      data: {
        targetBusinessId: dto.targetBusinessId,
        addressLine: dto.addressLine,
        preferredDate: dto.preferredDate,
        preferredWindow: dto.preferredWindow,
        clientId: user.sub,
        categoryId: dto.categoryId,
        addressId: dto.addressId,
        title: dto.title,
        description: dto.description,
        city: dto.city,
        state: dto.state,
        latitude: dto.latitude,
        longitude: dto.longitude,
        budgetMinCents: dto.budgetMinCents,
        budgetMaxCents: dto.budgetMaxCents,
        currency: dto.currency ?? 'BRL',
        expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : undefined,
      },
      include: REQUEST_INCLUDE,
    });
  }

  listOpen(query: ListServiceRequestsQueryDto = {}) {
    return this.prisma.serviceRequest.findMany({
      where: {
        status: query.status ?? { in: OPEN_STATUSES },
        // Pedido endereçado a um profissional não é público.
        targetBusinessId: null,
        city: query.city
          ? {
              contains: query.city,
              mode: 'insensitive',
            }
          : undefined,
        categoryId: query.categoryId,
      },
      select: PUBLIC_REQUEST_SELECT,
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  /** Pedidos para um profissional: os dele, os que respondeu e os abertos da cidade. */
  async listInbox(user: AuthenticatedUser, businessId: string) {
    await this.businessesService.assertCanManageBusiness(user, businessId);
    const business = await this.prisma.business.findUniqueOrThrow({
      where: { id: businessId },
      select: { city: true, ownerId: true },
    });
    const city = business.city?.split(',')[0].trim();

    const requests = await this.prisma.serviceRequest.findMany({
      where: {
        clientId: { not: business.ownerId },
        OR: [
          { targetBusinessId: businessId },
          { proposals: { some: { businessId } } },
          ...(city
            ? [
                {
                  targetBusinessId: null,
                  status: { in: OPEN_STATUSES },
                  city: { contains: city, mode: 'insensitive' as const },
                },
              ]
            : []),
        ],
      },
      include: REQUEST_INCLUDE,
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    return requests.map((request) => viewForProvider(request, businessId));
  }

  async cancel(user: AuthenticatedUser, requestId: string) {
    const { count } = await this.prisma.serviceRequest.updateMany({
      where: {
        id: requestId,
        clientId: user.sub,
        status: { in: OPEN_STATUSES },
      },
      data: { status: ServiceRequestStatus.CANCELLED },
    });

    if (!count) {
      throw new BadRequestException({
        code: 'SERVICE_REQUEST_NOT_OPEN',
        message: 'Only your open requests can be cancelled.',
      });
    }

    return this.getById(user, requestId);
  }

  async listMine(user: AuthenticatedUser) {
    const requests = await this.prisma.serviceRequest.findMany({
      where: { clientId: user.sub },
      include: REQUEST_INCLUDE,
      orderBy: { createdAt: 'desc' },
    });
    return requests.map(hidePayment);
  }

  /** Quem teve a proposta aceita encerra o serviço. */
  async complete(user: AuthenticatedUser, requestId: string) {
    await this.assertAcceptedProvider(user, requestId);
    const { count } = await this.prisma.serviceRequest.updateMany({
      where: { id: requestId, status: ServiceRequestStatus.ACCEPTED },
      data: {
        status: ServiceRequestStatus.COMPLETED,
        completedAt: new Date(),
      },
    });

    if (!count) {
      throw new BadRequestException({
        code: 'SERVICE_REQUEST_NOT_ACCEPTED',
        message: 'Only accepted requests can be completed.',
      });
    }
    await this.eventEmitter.emitAsync('service-request.completed', {
      requestId,
    });

    return this.getById(user, requestId);
  }

  async recordPayment(
    user: AuthenticatedUser,
    requestId: string,
    dto: RecordPaymentDto,
  ) {
    return this.writePayment(user, requestId, paymentData(dto));
  }

  async clearPayment(user: AuthenticatedUser, requestId: string) {
    return this.writePayment(user, requestId, NO_PAYMENT);
  }

  private async writePayment(
    user: AuthenticatedUser,
    requestId: string,
    data: Prisma.ServiceRequestUpdateManyMutationInput,
  ) {
    await this.assertAcceptedProvider(user, requestId);
    const { count } = await this.prisma.serviceRequest.updateMany({
      where: { id: requestId, status: ServiceRequestStatus.COMPLETED },
      data,
    });

    if (!count) {
      throw new BadRequestException({
        code: 'PAYMENT_NOT_ALLOWED',
        message: 'Only completed requests can have a payment.',
      });
    }

    return this.getById(user, requestId);
  }

  private async assertAcceptedProvider(
    user: AuthenticatedUser,
    requestId: string,
  ) {
    const accepted = await this.prisma.serviceRequestProposal.findFirst({
      where: { requestId, status: ServiceProposalStatus.ACCEPTED },
      select: { businessId: true },
    });

    if (!accepted) {
      throw new BadRequestException({
        code: 'SERVICE_REQUEST_NOT_ACCEPTED',
        message: 'This request has no accepted proposal.',
      });
    }

    await this.businessesService.assertCanManageBusiness(
      user,
      accepted.businessId,
    );
  }

  async getById(user: AuthenticatedUser, requestId: string) {
    const request = await this.prisma.serviceRequest.findUnique({
      where: { id: requestId },
      include: REQUEST_INCLUDE,
    });

    if (!request) {
      throw new NotFoundException({
        code: 'SERVICE_REQUEST_NOT_FOUND',
        message: 'Service request not found.',
      });
    }

    if (request.clientId === user.sub) {
      return hidePayment(request);
    }

    const businesses = await this.prisma.business.findMany({
      where: { ownerId: user.sub },
      select: { id: true, city: true },
    });
    const mine = businesses.find(
      (business) =>
        request.targetBusinessId === business.id ||
        request.proposals.some((item) => item.businessId === business.id) ||
        (!request.targetBusinessId &&
          OPEN_STATUSES.includes(request.status) &&
          Boolean(business.city) &&
          request.city
            .toLowerCase()
            .includes(business.city!.split(',')[0].trim().toLowerCase())),
    );

    if (!mine) {
      throw new ForbiddenException({
        code: 'SERVICE_REQUEST_ACCESS_FORBIDDEN',
        message: 'You do not have access to this service request.',
      });
    }

    return viewForProvider(request, mine.id);
  }

  async createProposal(
    user: AuthenticatedUser,
    requestId: string,
    dto: CreateServiceProposalDto,
  ) {
    await this.businessesService.assertCanManageBusiness(user, dto.businessId);

    const [request, business] = await Promise.all([
      this.prisma.serviceRequest.findUnique({ where: { id: requestId } }),
      this.prisma.business.findUnique({ where: { id: dto.businessId } }),
    ]);

    if (!request || !OPEN_STATUSES.includes(request.status)) {
      throw new BadRequestException({
        code: 'SERVICE_REQUEST_NOT_OPEN',
        message: 'Only open requests can receive proposals.',
      });
    }

    if (!business) {
      throw new NotFoundException({
        code: 'BUSINESS_NOT_FOUND',
        message: 'Business not found.',
      });
    }

    await this.blocks.assertNoBlock(request.clientId, business.ownerId);

    if (request.targetBusinessId && request.targetBusinessId !== business.id) {
      throw new ForbiddenException({
        code: 'SERVICE_REQUEST_ACCESS_FORBIDDEN',
        message: 'This request was sent to another professional.',
      });
    }

    if (request.clientId === user.sub) {
      throw new BadRequestException({
        code: 'SERVICE_REQUEST_OWN',
        message: 'You cannot send a proposal to your own request.',
      });
    }

    return this.prisma.$transaction(async (tx) => {
      // Enviar de novo corrige a proposta anterior.
      const data = {
        message: dto.message,
        estimatedPriceCents: dto.estimatedPriceCents,
        estimatedDurationMinutes: dto.estimatedDurationMinutes,
        status: ServiceProposalStatus.SENT,
      };
      const sent = await tx.serviceRequestProposal.findUnique({
        where: {
          requestId_businessId: { requestId, businessId: dto.businessId },
        },
        select: { id: true },
      });
      if (!sent) {
        await this.plans.assertCanPropose(tx, dto.businessId);
      }

      const proposal = await tx.serviceRequestProposal.upsert({
        where: {
          requestId_businessId: { requestId, businessId: dto.businessId },
        },
        create: { requestId, businessId: dto.businessId, ...data },
        update: data,
      });

      await tx.serviceRequest.update({
        where: { id: requestId },
        data: { status: ServiceRequestStatus.IN_NEGOTIATION },
      });

      return proposal;
    });
  }

  async acceptProposal(
    user: AuthenticatedUser,
    requestId: string,
    proposalId: string,
  ) {
    const request = await this.prisma.serviceRequest.findUnique({
      where: { id: requestId },
    });

    if (!request || request.clientId !== user.sub) {
      throw new ForbiddenException({
        code: 'SERVICE_REQUEST_ACCESS_FORBIDDEN',
        message: 'Only the requester can accept a proposal.',
      });
    }

    if (!OPEN_STATUSES.includes(request.status)) {
      throw new BadRequestException({
        code: 'SERVICE_REQUEST_NOT_OPEN',
        message: 'This request can no longer accept proposals.',
      });
    }

    return this.prisma.$transaction(async (tx) => {
      const proposal = await tx.serviceRequestProposal.findFirstOrThrow({
        where: { id: proposalId, requestId },
      });

      await tx.serviceRequestProposal.updateMany({
        where: { requestId, id: { not: proposal.id } },
        data: { status: ServiceProposalStatus.REJECTED },
      });

      await tx.serviceRequest.update({
        where: { id: requestId },
        data: {
          status: ServiceRequestStatus.ACCEPTED,
          acceptedProposalId: proposal.id,
        },
      });

      return tx.serviceRequestProposal.update({
        where: { id: proposal.id },
        data: { status: ServiceProposalStatus.ACCEPTED },
      });
    });
  }
}
