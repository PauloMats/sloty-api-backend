-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('PIX', 'CASH', 'CARD', 'OTHER');

-- AlterTable
ALTER TABLE "Appointment" ADD COLUMN     "priceCents" INTEGER,
ADD COLUMN     "receivedCents" INTEGER,
ADD COLUMN     "paymentMethod" "PaymentMethod",
ADD COLUMN     "paidAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "ServiceRequest" ADD COLUMN     "completedAt" TIMESTAMP(3),
ADD COLUMN     "receivedCents" INTEGER,
ADD COLUMN     "paymentMethod" "PaymentMethod",
ADD COLUMN     "paidAt" TIMESTAMP(3);

-- Agendamentos antigos ficam com o preço de hoje; daqui em diante o preço é o da reserva.
UPDATE "Appointment" AS a SET "priceCents" = s."priceCents" FROM "Service" AS s WHERE a."serviceId" = s."id";
