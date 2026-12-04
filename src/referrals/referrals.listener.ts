import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { PrismaService } from '../prisma/prisma.service';
import { ReferralsService } from './referrals.service';

/** A conclusão do serviço não pode falhar por causa da indicação. */
@Injectable()
export class ReferralsListener {
  private readonly logger = new Logger(ReferralsListener.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly referrals: ReferralsService,
  ) {}

  @OnEvent('appointment.completed')
  onAppointmentCompleted({ appointmentId }: { appointmentId: string }) {
    return this.safely(async () => {
      const appointment = await this.prisma.appointment.findUnique({
        where: { id: appointmentId },
        select: { businessId: true },
      });
      if (appointment) {
        await this.referrals.settleForBusiness(appointment.businessId);
      }
    });
  }

  @OnEvent('service-request.completed')
  onRequestCompleted({ requestId }: { requestId: string }) {
    return this.safely(async () => {
      const proposal = await this.prisma.serviceRequestProposal.findFirst({
        where: { requestId, status: 'ACCEPTED' },
        select: { businessId: true },
      });
      if (proposal) {
        await this.referrals.settleForBusiness(proposal.businessId);
      }
    });
  }

  private async safely(task: () => Promise<void>) {
    try {
      await task();
    } catch (error) {
      this.logger.error(
        'Referral reward failed',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
