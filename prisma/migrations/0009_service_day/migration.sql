-- AlterEnum
ALTER TYPE "AppointmentEventType" ADD VALUE 'ON_THE_WAY';
ALTER TYPE "AppointmentEventType" ADD VALUE 'ARRIVED';
ALTER TYPE "AppointmentEventType" ADD VALUE 'REVIEW_REQUESTED';

-- AlterTable
ALTER TABLE "Appointment" ADD COLUMN     "onTheWayAt" TIMESTAMP(3),
ADD COLUMN     "arrivedAt" TIMESTAMP(3),
ADD COLUMN     "reviewRequestedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Notification" ADD COLUMN     "readAt" TIMESTAMP(3);
