import { RecordPaymentDto } from '../dto/payment.dto';

export function paymentData(dto: RecordPaymentDto) {
  return {
    receivedCents: dto.amountCents,
    paymentMethod: dto.method,
    paidAt: new Date(),
  };
}

export const NO_PAYMENT = {
  receivedCents: null,
  paymentMethod: null,
  paidAt: null,
};

/** O recebimento é anotação do profissional: o cliente não precisa vê-la. */
export function hidePayment<T extends object>(record: T): T {
  return { ...record, ...NO_PAYMENT };
}
